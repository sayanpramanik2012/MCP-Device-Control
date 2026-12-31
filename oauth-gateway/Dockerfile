FROM python:3.12-slim

WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY relay_gateway.py trusted_context.py ./
COPY assets/ ./assets/

RUN useradd --system --uid 1000 --no-create-home oauthgw && chown -R 1000:1000 /app
USER 1000:1000

EXPOSE 18744
CMD ["python", "/app/relay_gateway.py"]
