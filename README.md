# Демонстрация вебинара 9: Realtime API + A2A + MCP + SSE

Этот проект — демо-приложение для вебинара OTUS по ИИ-агентам.

Приложение показывает сразу два режима работы:
- **A2A + SSE режим**: маршрутизация между агентами (Dispatcher → Jira Analyst) с таймлайном событий и tool-calling через MCP.
- **OpenAI Realtime режим**: low-latency voice/text взаимодействие через Realtime API (WebRTC), с fallback в SSE-режим.

---

## 1) Что демонстрирует приложение

- Мультиагентный паттерн **Agent-to-Agent (A2A)**.
- Подключение внешних инструментов Jira через **MCP (stdio)**.
- Потоковую наблюдаемость через **SSE timeline**.
- Bootstrap Realtime-сессии через backend (`ephemeral` ключ на клиент).
- Практический fallback-сценарий для live-демо.

---

## 2) Архитектура (актуальная)

### Компоненты
- **Frontend** (`src/public/*`): UI, переключение режимов, отображение timeline.
- **Backend** (`src/index.ts`): SSE endpoint, A2A orchestration, Realtime session bootstrap.
- **Dispatcher Agent (Agent A)** (`src/agent.ts`): принимает prompt и решает маршрут.
- **Jira Analyst Agent (Agent B)** (`src/agent.ts` + LangGraph): работает с Jira-инструментами через MCP.
- **MCP Client** (`src/mcp-client.ts`): соединение с mock/real Jira MCP сервером.
- **Mock Jira MCP Server** (`src/mock-jira-mcp-server.ts`): локальная демонстрация без внешней Jira.

### Поток A2A + SSE

```mermaid
sequenceDiagram
    autonumber
    participant Browser
    participant Backend
    participant D as Agent A Dispatcher
    participant J as Agent B Jira Analyst
    participant MCP as Jira MCP

    Browser->>Backend: GET /api/events
    Backend-->>Browser: event: setup(clientId)

    Browser->>Backend: POST /api/chat {clientId, prompt}
    Backend-->>Browser: 202 Accepted

    Backend->>D: decide route
    Backend-->>Browser: a2a_handoff_started
    Backend-->>Browser: a2a_handoff_completed

    alt route = jira_analyst
      Backend->>J: streamEvents(...)
      J->>MCP: tool calls
      Backend-->>Browser: tool_started/tool_finished/llm_token
    else route = dispatcher_direct
      D-->>Backend: direct answer stream
      Backend-->>Browser: llm_token
    end

    Backend-->>Browser: agent_finished
```

### Поток OpenAI Realtime

```mermaid
sequenceDiagram
    autonumber
    participant Browser
    participant Backend
    participant OpenAI

    Browser->>Backend: POST /api/realtime/session
    Backend->>OpenAI: POST /v1/realtime/client_secrets
    OpenAI-->>Backend: ephemeral client secret
    Backend-->>Browser: session payload

    Browser->>OpenAI: POST /v1/realtime/calls (SDP)
    OpenAI-->>Browser: audio/text stream
```

---

## 3) API endpoints

### `GET /api/events`
Открывает SSE-канал, выдаёт событие `setup` с `clientId`.

### `POST /api/chat`
Запускает A2A/SSE-обработку:
- принимает `{ clientId, prompt }`;
- сразу отвечает `202 Accepted`;
- результат и прогресс идут через SSE-события.

### `POST /api/realtime/session`
Создаёт ephemeral client secret на backend и возвращает payload для WebRTC-подключения клиента.

---

## 4) SSE-события в интерфейсе

### Базовые
- `setup`
- `agent_started`
- `llm_token`
- `agent_finished`
- `error`

### Инструменты (Jira/MCP)
- `tool_started`
- `tool_finished`

### A2A
- `a2a_handoff_started`
- `a2a_handoff_completed`

### Realtime
- `realtime_session_started`
- `realtime_session_error`

---

## 5) Структура проекта

```text
.
├── .env.example
├── package.json
├── start-all.ts
├── webinar-09-realtime-a2a-slides.md
└── src/
    ├── agent.ts
    ├── index.ts
    ├── mcp-client.ts
    ├── mock-jira-mcp-server.ts
    ├── proxy.ts
    └── public/
        ├── app.js
        ├── index.html
        └── style.css
```

---

## 6) Конфигурация окружения

Скопируйте `.env.example` в `.env` и заполните значения.

### Основные переменные

```bash
# Backend
PORT=3000

# LLM для A2A/SSE режима
OPENROUTER_API_KEY=...
OPENROUTER_MODEL=google/gemini-3-flash

# OpenAI Realtime (для режима voice/text)
OPENAI_API_KEY=...
OPENAI_REALTIME_MODEL=gpt-realtime
OPENAI_REALTIME_VOICE=alloy

# MCP режим Jira
USE_MOCK_JIRA=true
# Если USE_MOCK_JIRA=false:
# JIRA_URL=https://your-domain.atlassian.net
# JIRA_EMAIL=you@example.com
# JIRA_API_TOKEN=...
```

---

## 7) Запуск

### Установка

```bash
npm install
```

### Вариант A: backend без proxy

```bash
npm run dev
```

Откройте: `http://localhost:3000`

### Вариант B: backend + HTTPS proxy (для WebRTC-демо)

```bash
# Важно: proxy по умолчанию ждёт backend на порту 3001.

npm run start:all
```

Откройте: `https://localhost:3443` (примите self-signed сертификат).

---

## 8) Как пользоваться UI

1. Дождитесь подключения SSE (получение `Session ID`).
2. Выберите режим:
   - `A2A + SSE (Jira tools)`
   - `OpenAI Realtime (voice/text)`
3. Введите prompt и нажмите `Run Agent Run`.
4. Следите за:
   - timeline справа (handoff/tool/realtime события),
   - потоковым ответом в блоке output.
5. Для Realtime можно завершить сессию кнопкой `Stop Realtime Session`.

---

## 9) Демо-сценарии для вебинара

### Happy path (A2A + Jira)
- Prompt: «Найди открытые баги фронтенда в Jira и сделай приоритизацию».
- Ожидаемые события: `a2a_handoff_*`, `tool_*`, `llm_token`, `agent_finished`.

### Happy path (Realtime)
- Переключите режим на Realtime.
- Дайте текстовый или голосовой prompt.
- Проверьте создание session, WebRTC connect и поток ответа.

### Failure/fallback
- Отсутствует `OPENAI_API_KEY` → `realtime_session_error`.
- Нет доступа к микрофону → text-only режим.
- Переключение обратно на `A2A + SSE` для стабильного продолжения.

---

## 10) Важные замечания

- Realtime режим требует рабочий `OPENAI_API_KEY` и стабильный интернет.
- Для live-демо рекомендуется заранее проверить:
  - доступ к микрофону в браузере,
  - успешный вызов `/api/realtime/session`,
  - fallback сценарий через `A2A + SSE`.
- `USE_MOCK_JIRA=true` — лучший режим для предсказуемой демонстрации на вебинаре.

---

## 11) Полезные скрипты

- `npm run dev` — backend в watch режиме.
- `npm run start` — backend без watch.
- `npm run build` — TypeScript build (`tsc`).
- `npm run mock-mcp` — отдельно запустить mock MCP сервер.
- `npm run proxy` — запустить только HTTPS proxy.
- `npm run start:all` — backend + proxy.

---

## 12) Слайды вебинара

Готовый markdown-дек для занятия 9:
- `webinar-09-realtime-a2a-slides.md`
