"""Typed settings, read from the environment or backend/.env."""

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    gemini_api_key: str = ""
    # Web search. Required: without it the agent refuses to research rather than guess.
    tavily_api_key: str = ""
    search_usd: float = 0.008
    # Tried in order; the next one is used when a model is busy or out of quota.
    agent_text_models: list[str] = [
        "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite",
    ]
    # Looking at photos. Not with Gemini's best: a full wardrobe would use up the day's 20 requests, which
    # picking outfits needs more.
    agent_tag_models: list[str] = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.5-flash-lite"]
    # Putting outfits together needs the most taste and few calls, so the best free model goes first
    # (20 free requests a day; a dressing takes 1 or 2). It often doesn't answer, so open models follow. Those with
    # @cf/ run on Cloudflare's free daily allowance, and are left out without its keys.
    agent_dress_models: list[str] = [
        "gemini-4-hydrogen", "@cf/qwen/qwen3.8-27b", "gemini-3.5-flash-lite", "@cf/google/gemma-4-26b-a4b-it",
        "gemini-3.1-flash-lite", "@cf/openai/gpt-oss-120b",
    ]
    agent_image_model: str = "gemini-3.1-flash-lite-image"
    # Knowledge store: vectors for public web text only.
    embed_model: str = "gemini-embedding-001"
    embed_dims: int = 768
    embed_per_minute: int = 90   # free tier allows 100 texts a minute; keep a margin
    # Free pictures while testing. When both are set, Cloudflare draws instead of Gemini.
    cloudflare_account_id: str = ""
    cloudflare_api_token: str = ""
    # Draws the pieces worth buying, from words. The lightest: a day's free allowance is 95 of these.
    cloudflare_piece_model: str = "@cf/black-forest-labs/flux-2-klein-4b"
    cloudflare_image_model: str = "@cf/black-forest-labs/flux-2-klein-4b"
    # A GPU rented by the second (modal_app.py). When all three are set, it draws instead of both.
    modal_url: str = ""
    modal_key: str = ""
    modal_secret: str = ""
    # Hard stop for all users together, per UTC day.
    agent_daily_usd: float = 1.0
    agent_db_path: str = "agent.db"

    # Frontend origins allowed to call the API, as a JSON list.
    allowed_origins: list[str] = ["http://localhost:5173"]


settings = Settings()
