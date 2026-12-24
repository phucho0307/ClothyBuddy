# Clothy Buddy

Name any style. An AI agent researches it, shows you what it found, and builds outfits from the clothes you already own. Your wardrobe stays on your device.

How it works, what it costs and what's next: [docs/AGENT_PLAN.md](docs/AGENT_PLAN.md)

## Run it

You need Python 3.11+ and Node 20+.

```bash
# Terminal 1
cd backend
python -m venv .venv
.venv\Scripts\activate            # macOS/Linux: source .venv/bin/activate
pip install -r requirements-dev.txt
copy .env.example .env            # then add your keys
uvicorn main:app --reload --port 8000

# Terminal 2
cd frontend
npm install
npm run dev
```

Open http://localhost:5173

## Test it

```bash
cd backend && pytest
cd frontend && npm test
```
