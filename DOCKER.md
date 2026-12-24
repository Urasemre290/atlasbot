# Running with Docker

Requirements: Docker Desktop (Windows/macOS) or Docker Engine + Compose 2.24+ (Linux).

```bash
docker compose up -d --build
```

Dashboard: http://localhost:3000 (You can connect to WhatsApp using a QR code or phone number). The panel has no password and is reachable only from this computer.

| Action | Command |
| :--- | :--- |
| View logs | `docker compose logs -f` |
| Stop | `docker compose down` |
| Refresh | `docker compose up -d --build` |
| Delete everything (including WhatsApp session) | `docker compose down -v` |

## Anthropic Claude
Select “Anthropic Claude” in the Settings tab and enter your API key. You can also add the key to `.env` as `ANTHROPIC_API_KEY`.

## Ollama
The address must be `http://host.docker.internal:11434/v1`, and “Local Endpoint Permission” must be enabled in the panel.
On Linux, Ollama must be listening on an interface accessible from the container (`OLLAMA_HOST`).

## Migrating Existing Data
If you previously used the service without Docker, in the project directory (after the container has been created once):

```bash
docker compose stop
docker compose cp ./data/. atlasbot:/app/data
docker compose cp ./.wa_auth/. atlasbot:/app/.wa_auth
docker compose run --rm --user root atlasbot chown -R node:node /app/data /app/.wa_auth
docker compose up -d
```
