# Atlas Bot

A WhatsApp AI assistant with a web control panel. It runs on your own computer.

> **Warning:** This project is unofficial and is not affiliated with WhatsApp or Meta. It uses the unofficial [Baileys](https://github.com/WhiskeySockets/Baileys) library. Your account may be restricted or banned. Use it at your own risk.

> **Note:** The control panel is available in English, Turkish, German and Russian. The language is chosen on the first visit and can be changed at any time with the language button at the top.

## Features

- Connect WhatsApp by **QR code** or by **phone number** (an 8-character pairing code)
- AI providers: Google Gemini, Anthropic Claude, OpenAI, Groq, OpenRouter, DeepSeek, or a local Ollama
- Choose the model yourself: type the model name you want for your provider
- Messages prepared from the panel are **never sent without your approval**
- Automatic replies when someone calls the bot by name (the call name follows the selected model, e.g. `Gemini` or `Claude`, unless you set your own name)
- Voice message transcription (Gemini, OpenAI, Groq), image analysis, chat memory, allowed contacts list, audit log

## Call name and language

- **Call name:** Unless you type your own name in the Settings tab, the call name is taken from the selected model. For example, `gemini-…` gives `Gemini`, `claude-…` gives `Claude`, `gpt-…` gives `GPT` and `deepseek-…` gives `DeepSeek`. Changing the model changes the call name. Your own name is kept when the model changes; clear the field and save to go back to the automatic name.
- **Call name and WhatsApp:** People call the bot by this name, so after changing the model, use the new name in WhatsApp.
- **Owner number:** Set it in the Settings tab. It is not read from `.env`. If it is empty, the bot uses the number it is connected with for the self-chat lock.
- **Language:** The language selection appears on the first visit. Your choice is saved in the browser, and the system language is marked `AUTO`.

## Important: automatic replies

Automatic replies are **sent without waiting for approval**. They are enabled by default for private chats and groups.

- When the allowed contacts mode is on, only listed contacts can call the bot in private chats.
- **The list does not apply to groups:** anyone in a group can call the bot, which uses your API quota.

Turn automatic replies off in the panel's settings if you do not want this.

## Requirements

- Node.js **22.18 or newer** and npm **10 or newer** (for the Node.js option), **or**
- Docker Desktop / Docker Engine with Compose 2.24+ (for the Docker option)

## Quick start (Node.js)

```bash
git clone https://github.com/YOUR_USERNAME/atlas-bot.git
cd atlas-bot
npm install
npm start
```

`npm start` builds the control panel and starts the server. Then open **http://localhost:3000**.

- Development mode with live reload: `npm run dev`
- Only build the panel: `npm run build`

## Quick start (Docker)

```bash
docker compose up -d --build
```

Open **http://localhost:3000**. See [DOCKER.md](DOCKER.md) for details (Turkish).

## First use

1. Open the panel. It has no password and opens directly.
2. Go to the **Connection** tab and choose one of:
   - **QR code**: scan it with WhatsApp → Linked devices → Link a device.
   - **Phone number**: enter your number with the country code, without `+` or a leading `0`. WhatsApp shows an 8-character code; on your phone choose *Link with phone number instead* and type the code.
3. Go to the **Settings** tab, choose the AI provider, enter the API key, and type the model name. Use **Test** to check the connection.

To log out of WhatsApp, use **Reset session** on the Connection tab. You can then connect again with either method.

## Configuration

Copy `.env.example` to `.env`. Every field is optional; you can also set API keys in the panel.

| Variable | Description |
| :--- | :--- |
| `PORT` | Panel port (default `3000`) |
| `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `DEEPSEEK_API_KEY` | Provider keys, used when no key is entered in the panel |
| `TAVILY_API_KEY` | Web search with Tavily (DuckDuckGo is used if empty) |
| `OLLAMA_BASE_URL` | Ollama address (default `http://localhost:11434/v1`) |

The settings tab has an option "Do not use server keys" (off by default). When it is on, only the key entered in the panel is used.

## Anthropic Claude notes

- Claude is used through Anthropic's OpenAI-compatible endpoint. Anthropic describes this layer as intended for testing and comparison; for production use, the native Messages API is recommended.
- Voice message transcription is not available with Claude. Voice messages are skipped when Claude is selected; use Gemini, OpenAI or Groq for voice.
- Images are supported; video analysis is Gemini-only.

## Security and privacy

- Messages, chat history and voice messages are sent to the AI provider you choose to generate replies.
- **Never share** `.env`, the `data/` folder or `.wa_auth/`. Anyone with `.wa_auth/` can access your WhatsApp account. The `data/` folder also contains your API key if you entered it in the panel.
- The control panel has no password. It only listens on this computer (`127.0.0.1`) and rejects requests whose host name is not `localhost`. Do not publish its port to your network.

## Troubleshooting

| Problem | Solution |
| :--- | :--- |
| `EBADENGINE` or install fails | Update Node.js to 22.18 or newer |
| Port 3000 is in use | Set `PORT=3001` in `.env` |
| "dist/index.html not found" | Run `npm run build` (or use `npm start`, which builds first) |
| Pairing code is not accepted | The code expires. Request a new one from the Connection tab |
| Docker error | Check `docker compose logs -f` |

## Project structure

- `server.ts`: Express and Socket.io server
- `server/`: AI, WhatsApp, storage and translation services
- `src/`: React + Tailwind control panel

## License

MIT. See [LICENSE](LICENSE).
