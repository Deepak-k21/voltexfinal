from fastapi import FastAPI, APIRouter, HTTPException, Depends, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from dotenv import load_dotenv
from starlette.middleware.cors import CORSMiddleware
from motor.motor_asyncio import AsyncIOMotorClient
import os
import logging
from pathlib import Path
from pydantic import BaseModel, Field, EmailStr
from typing import List, Optional
from datetime import datetime, timedelta
from bson import ObjectId
import jwt as pyjwt  # This is PyJWT
from jwt import ExpiredSignatureError, InvalidTokenError
from passlib.context import CryptContext
from dotenv import load_dotenv

app = FastAPI(docs_url="/api/docs", redoc_url=None)
ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / '.env')

MONGODB_URL = os.getenv("MONGODB_URL", "mongodb://localhost:27017")
DB_NAME = os.getenv("DB_NAME", "voltex")

# Optional: Debug print (remove later)
print(f"Connecting to MongoDB: {MONGODB_URL}/{DB_NAME}")

PORT = int(os.getenv("PORT", 8000))
if not MONGODB_URL:
    raise RuntimeError("Add MongoDB plugin in Railway!")

from motor.motor_asyncio import AsyncIOMotorClient
client = AsyncIOMotorClient(MONGODB_URL)
db = client[DB_NAME]

print(f"Connected to MongoDB: {DB_NAME}")
client = AsyncIOMotorClient(MONGODB_URL)
db = client[DB_NAME]

# Security
pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
SECRET_KEY = "voltex-secret-key-change-in-production"
ALGORITHM = "HS256"
security = HTTPBearer()

# Create the main app
app = FastAPI(title="VOLTEX API")
api_router = APIRouter(prefix="/api")

# Models
class PyObjectId(ObjectId):
    @classmethod
    def __get_validators__(cls):
        yield cls.validate

    @classmethod
    def validate(cls, v):
        if not ObjectId.is_valid(v):
            raise ValueError("Invalid objectid")
        return ObjectId(v)

    @classmethod
    def __get_pydantic_json_schema__(cls, field_schema):
        field_schema.update(type="string")

class ProjectBase(BaseModel):
    name: str
    description: str
    category: str  # Web, Software, Hardware
    technologies: List[str]
    image: str  # base64
    link: Optional[str] = None

class ProjectCreate(ProjectBase):
    pass

class ProjectUpdate(ProjectBase):
    pass

class Project(ProjectBase):
    id: str
    created_at: datetime

    class Config:
        populate_by_name = True

class TeamMemberBase(BaseModel):
    name: str
    role: str
    bio: str
    image: str  # base64
    linkedin: Optional[str] = None
    github: Optional[str] = None

class TeamMemberCreate(TeamMemberBase):
    pass

class TeamMemberUpdate(TeamMemberBase):
    pass

class TeamMember(TeamMemberBase):
    id: str
    created_at: datetime

    class Config:
        populate_by_name = True

class ContactMessage(BaseModel):
    name: str
    email: EmailStr
    message: str
    created_at: datetime = Field(default_factory=datetime.utcnow)

class ContactMessageCreate(BaseModel):
    name: str
    email: EmailStr
    message: str

class LoginRequest(BaseModel):
    username: str
    password: str

class LoginResponse(BaseModel):
    token: str
    username: str

# FIXED JWT FUNCTIONS
def create_access_token(data: dict):
    to_encode = data.copy()
    expire = datetime.utcnow() + timedelta(hours=24)
    to_encode.update({"exp": expire})
    encoded_jwt = pyjwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)
    return encoded_jwt

async def get_current_user(credentials: HTTPAuthorizationCredentials = Depends(security)):
    try:
        token = credentials.credentials
        payload = pyjwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        username: str = payload.get("sub")
        if username is None:
            raise HTTPException(status_code=401, detail="Invalid authentication credentials")
        return username
    except ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Token has expired")
    except InvalidTokenError:
        raise HTTPException(status_code=401, detail="Invalid token")
    except Exception:
        raise HTTPException(status_code=401, detail="Could not validate credentials")
# Auth Routes
@api_router.post("/auth/login", response_model=LoginResponse)
async def login(login_data: LoginRequest):
    if login_data.username == "deepak" and login_data.password == "deepak_000#":
        token = create_access_token({"sub": login_data.username})
        return LoginResponse(token=token, username=login_data.username)
    raise HTTPException(status_code=401, detail="Invalid username or password")

# Project Routes
@api_router.get("/projects", response_model=List[Project])
async def get_projects(category: Optional[str] = None):
    query = {}
    if category:
        query["category"] = category
    
    projects = await db.projects.find(query).sort("created_at", -1).to_list(1000)
    return [
        Project(
            id=str(project["_id"]),
            name=project["name"],
            description=project["description"],
            category=project["category"],
            technologies=project["technologies"],
            image=project["image"],
            link=project.get("link"),
            created_at=project["created_at"]
        )
        for project in projects
    ]

@api_router.post("/projects", response_model=Project)
async def create_project(project: ProjectCreate, username: str = Depends(get_current_user)):
    project_dict = project.dict()
    project_dict["created_at"] = datetime.utcnow()
    
    result = await db.projects.insert_one(project_dict)
    created_project = await db.projects.find_one({"_id": result.inserted_id})
    
    return Project(
        id=str(created_project["_id"]),
        name=created_project["name"],
        description=created_project["description"],
        category=created_project["category"],
        technologies=created_project["technologies"],
        image=created_project["image"],
        link=created_project.get("link"),
        created_at=created_project["created_at"]
    )

@api_router.put("/projects/{project_id}", response_model=Project)
async def update_project(project_id: str, project: ProjectUpdate, username: str = Depends(get_current_user)):
    if not ObjectId.is_valid(project_id):
        raise HTTPException(status_code=400, detail="Invalid project ID")
    
    project_dict = project.dict()
    result = await db.projects.update_one(
        {"_id": ObjectId(project_id)},
        {"$set": project_dict}
    )
    
    if result.modified_count == 0:
        raise HTTPException(status_code=404, detail="Project not found")
    
    updated_project = await db.projects.find_one({"_id": ObjectId(project_id)})
    return Project(
        id=str(updated_project["_id"]),
        name=updated_project["name"],
        description=updated_project["description"],
        category=updated_project["category"],
        technologies=updated_project["technologies"],
        image=updated_project["image"],
        link=updated_project.get("link"),
        created_at=updated_project["created_at"]
    )

@api_router.delete("/projects/{project_id}")
async def delete_project(project_id: str, username: str = Depends(get_current_user)):
    if not ObjectId.is_valid(project_id):
        raise HTTPException(status_code=400, detail="Invalid project ID")
    
    result = await db.projects.delete_one({"_id": ObjectId(project_id)})
    if result.deleted_count == 0:
        raise HTTPException(status_code=404, detail="Project not found")
    
    return {"message": "Project deleted successfully"}

# Team Routes
@api_router.get("/team", response_model=List[TeamMember])
async def get_team_members():
    members = await db.team_members.find().sort("created_at", -1).to_list(1000)
    return [
        TeamMember(
            id=str(member["_id"]),
            name=member["name"],
            role=member["role"],
            bio=member["bio"],
            image=member["image"],
            linkedin=member.get("linkedin"),
            github=member.get("github"),
            created_at=member["created_at"]
        )
        for member in members
    ]

@api_router.post("/team", response_model=TeamMember)
async def create_team_member(member: TeamMemberCreate, username: str = Depends(get_current_user)):
    member_dict = member.dict()
    member_dict["created_at"] = datetime.utcnow()
    
    result = await db.team_members.insert_one(member_dict)
    created_member = await db.team_members.find_one({"_id": result.inserted_id})
    
    return TeamMember(
        id=str(created_member["_id"]),
        name=created_member["name"],
        role=created_member["role"],
        bio=created_member["bio"],
        image=created_member["image"],
        linkedin=created_member.get("linkedin"),
        github=created_member.get("github"),
        created_at=created_member["created_at"]
    )

@api_router.put("/team/{member_id}", response_model=TeamMember)
async def update_team_member(member_id: str, member: TeamMemberUpdate, username: str = Depends(get_current_user)):
    if not ObjectId.is_valid(member_id):
        raise HTTPException(status_code=400, detail="Invalid member ID")
    
    member_dict = member.dict()
    result = await db.team_members.update_one(
        {"_id": ObjectId(member_id)},
        {"$set": member_dict}
    )
    
    if result.modified_count == 0:
        raise HTTPException(status_code=404, detail="Team member not found")
    
    updated_member = await db.team_members.find_one({"_id": ObjectId(member_id)})
    return TeamMember(
        id=str(updated_member["_id"]),
        name=updated_member["name"],
        role=updated_member["role"],
        bio=updated_member["bio"],
        image=updated_member["image"],
        linkedin=updated_member.get("linkedin"),
        github=updated_member.get("github"),
        created_at=updated_member["created_at"]
    )

@api_router.delete("/team/{member_id}")
async def delete_team_member(member_id: str, username: str = Depends(get_current_user)):
    if not ObjectId.is_valid(member_id):
        raise HTTPException(status_code=400, detail="Invalid member ID")
    
    result = await db.team_members.delete_one({"_id": ObjectId(member_id)})
    if result.deleted_count == 0:
        raise HTTPException(status_code=404, detail="Team member not found")
    
    return {"message": "Team member deleted successfully"}

# Contact Routes
@api_router.post("/contact")
async def submit_contact(message: ContactMessageCreate):
    message_dict = message.dict()
    message_dict["created_at"] = datetime.utcnow()
    
    await db.contact_messages.insert_one(message_dict)
    return {"message": "Message sent successfully"}

@api_router.get("/contact", response_model=List[ContactMessage])
async def get_contact_messages(username: str = Depends(get_current_user)):
    messages = await db.contact_messages.find().sort("created_at", -1).to_list(1000)
    return [ContactMessage(**msg) for msg in messages]

# Services endpoint
@api_router.get("/services")
async def get_services():
    return [
        {
            "id": "1",
            "title": "Website Development",
            "description": "Custom web solutions with modern frameworks and responsive design",
            "icon": "web"
        },
        {
            "id": "2",
            "title": "Software Development",
            "description": "AI-powered applications, automation tools, and analytics platforms",
            "icon": "code"
        },
        {
            "id": "3",
            "title": "Hardware & IoT Projects",
            "description": "Innovative hardware solutions from robotics to smart systems",
            "icon": "hardware-chip"
        },
        {
            "id": "4",
            "title": "Final Year Projects",
            "description": "Complete support for student projects from concept to implementation",
            "icon": "school"
        }
    ]

# Include the router in the main app
app.include_router(api_router)

app.add_middleware(
    CORSMiddleware,
    allow_credentials=True,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)

@app.on_event("shutdown")
async def shutdown_db_client():
    client.close()

app.mount("/api", api_router, name="api")

# Serve static web app
app.mount("/assets", StaticFiles(directory="static/assets"), name="assets")

# Catch-all route for React Router
@app.get("/{full_path:path}")
async def serve_spa(full_path: str):
    file_path = os.path.join("static", full_path)
    if os.path.exists(file_path) and os.path.isfile(file_path):
        return FileResponse(file_path)
    return FileResponse("static/index.html")
