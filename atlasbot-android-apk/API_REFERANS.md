# AI Providers – Reference Note

This note was prepared based on a review of provider documentation as of December 2026.
Since model names are subject to change, check the provider’s deprecation page before use.

## Providers

| Provider | API Key | Base URL | Model | Note |
| :--- | :--- | :--- | :--- | :--- |
| Google Gemini | https://aistudio.google.com/app/apikey | `https://generativelanguage.googleapis.com/v1beta/openai/` | User-provided | Deprecation date not announced. Video analysis is available only on Gemini. |
| Anthropic Claude | https://platform.claude.com/keys/api-keys | `https://api.anthropic.com/v1/` | User-provided | No speech translation. See the Claude notes below. |
| OpenAI | https://platform.openai.com/api-keys | `https://api.openai.com/v1` | User input | Speech translation is performed using `whisper-1` (end-of-life: February 26, 2027). |
| Groq | https://console.groq.com/keys | `https://api.groq.com/openai/v1` | User input | `llama-3.3-70b-versatile` was shut down on August 16, 2026. Voice translation is handled by `whisper-large-v3-turbo`. |
| OpenRouter | https://openrouter.ai/keys | `https://openrouter.ai/api/v1` | User input | Single key for all models. |
| DeepSeek | https://platform.deepseek.com/api_keys | `https://api.deepseek.com` | User-specified | `deepseek-chat` and `deepseek-reasoner` were removed on July 24, 2026. |
| Ollama (local) | – | `http://localhost:11434/v1` | User-provided | No key required. |

The model field in the panel is a free-text field; you must find the model name in the provider’s documentation and enter it yourself. The application does not suggest a model name.

## Claude Notes

- The endpoint is Anthropic’s OpenAI SDK-compatible layer. Anthropic defines this layer for testing and comparison purposes; the native Messages API is recommended for production.
- Claude 4.7 and later models reject `temperature` values less than 1 with a 400 error. The application does not send a temperature to Claude.
- In Claude 5 models, thinking is enabled by default, and the `max_tokens` value is shared with thinking. The application sets the `max_tokens` value to at least 4096 for Claude.
- Audio input is not supported. Voice messages are skipped when Claude is selected; Gemini, OpenAI, or Groq is required for voice translation.
- Image analysis (photos) is supported; video is not supported.

## Conditions for the bot’s automatic response

1. The bot must be active.
2. A provider must be selected, and a valid API key must be entered (from the dashboard or the `.env` file).
3. The WhatsApp account must be linked via a QR code or phone number.
4. If “Approved Contacts” mode is enabled in a one-on-one chat, the sender must be on the list.


Translated with DeepL.com (free version)