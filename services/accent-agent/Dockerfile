# syntax=docker/dockerfile:1
FROM python:3.11-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

# Install the LiveKit Agents runtime. The same supported range is declared
# in pyproject.toml and is tested by the repository CI workflow.
RUN pip install --no-cache-dir "livekit-agents>=1.8.0,<2.0.0"

COPY --chown=10001:10001 agent.py /app/agent.py

# Run as an unprivileged user.
RUN useradd --system --uid 10001 --create-home --home-dir /home/agent agent
USER 10001:10001

# LiveKit Cloud injects LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET.
CMD ["python", "agent.py", "start"]
