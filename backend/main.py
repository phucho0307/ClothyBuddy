import truststore
truststore.inject_into_ssl()  # use the OS trust store for outbound TLS

import logging
import os

from dotenv import load_dotenv
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

load_dotenv()
# LangGraph pulls in LangSmith; it must never send traces (they would hold content).
os.environ["LANGSMITH_TRACING"] = os.environ["LANGCHAIN_TRACING_V2"] = "false"

logging.basicConfig()
logging.getLogger("agent").setLevel(logging.INFO)  # model, cost and timing per call

from config import settings
from routers import agent

app = FastAPI(title="Clothy Buddy API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)

app.include_router(agent.router, prefix="/api")


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    return JSONResponse(status_code=500, content={"detail": "Something broke. Try again."})


@app.get("/health")
async def health():
    return {"status": "ok"}
