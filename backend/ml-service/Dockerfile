FROM python:3.11-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 \
    libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

# Store pretrained ONNX weights outside /app/data so runtime classroom volume mounts never hide them
ENV ML_MODELS_DIR=/app/pretrained_models
ENV ML_ENV=production
RUN python scripts/download_models.py

RUN groupadd -r mluser && useradd -r -g mluser -d /app mluser \
    && mkdir -p /app/data/classrooms \
    && chown -R mluser:mluser /app

USER mluser
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
