# Демонстрация вебинара по AI-агентам в реальном времени: LangGraph JS + MCP + SSE

Этот проект — полноценная демонстрация, готовая к продакшену, для вебинара, посвящённого **коммуникации в реальном времени в AI-агентах**. Она показывает, как подключить AI-агента к внешним системам (Jira) с помощью **Протокола Контекста Модели (MCP)** и транслировать в браузер пошаговую хронологию выполнения агента и генерацию текста в реальном времени с помощью **Событий, отправляемых сервером (SSE)**.

---

## 1. Архитектура проекта

Приложение использует асинхронную архитектуру клиент-сервер для разделения инициации выполнения и событий в реальном времени.

```mermaid
sequenceDiagram
    autonumber
    actor User as Браузер (Frontend)
    participant Server as Express JS (Backend)
    participant Agent as LangGraph JS
    participant MCP as Jira MCP Server (Stdio)
    participant LLM as OpenRouter (API)

    User->>Server: GET /api/events (Установка SSE-соединения)
    Server-->>User: event: setup (data: clientId)
    Note over User,Server: SSE-канал открыт и ожидает
    
    User->>Server: POST /api/chat {clientId, prompt}
    Server-->>User: 202 Accepted {status: "processing"}
    
    Note over Server,Agent: Сервер инициирует выполнение агента асинхронно
    
    Server->>User: event: agent_started
    
    rect rgb(30, 41, 59)
        Note over Agent,MCP: Цикл инструментов
        Agent->>MCP: Список и вызов инструментов Jira
        Server->>User: event: tool_started (JQL Search)
        MCP-->>Agent: Возвращает список ошибок
        Server->>User: event: tool_finished
    end
    
    Agent->>LLM: Генерация резюме (stream: true)
    
    rect rgb(15, 23, 42)
        Note over LLM,User: Поток токенов в реальном времени
        LLM-->>Server: Часть токена
        Server-->>User: event: llm_token {token}
    end
    
    Server-->>User: event: agent_finished
```

### Ключевые архитектурные концепции:
1. **Разделение SSE**: Браузер устанавливает постоянное SSE-соединение через `GET /api/events`. Сервер выдаёт уникальный `clientId`. Запрос отправляется через `POST /api/chat` с указанием `clientId`. Express-сервер немедленно возвращает `202 Accepted` и выполняет LangGraph-агент в фоновом режиме, записывая все события выполнения в активный SSE-ответ клиенту.
2. **Динамическое сопоставление инструментов**: Агент подключается к Jira MCP-серверу через транспорт Standard Input/Output (Stdio), считывает объявленные инструменты, переводит их схемы JSON-Schema в схемы валидации Zod и регистрирует их динамически в LangGraph.
3. **Потоки событий LangGraph**: Мы используем API `streamEvents(..., { version: 'v2' })` для запроса LangGraph, сопоставляя события `on_chain_start`, `on_tool_start`, `on_tool_end`, `on_chat_model_stream` и `on_chain_end` напрямую с пользовательскими SSE-событиями.

---

## 2. Структура папок

```
.
├── package.json               # Зависимости и скрипты запуска
├── tsconfig.json              # Настройки компиляции TypeScript
├── .env                       # Активные переменные окружения
├── .env.example               # Шаблон конфигурации
├── README.md                  # Подробная документация (этот файл)
└── src/
    ├── index.ts               # REST-сервер и сервер SSE на Express.js
    ├── agent.ts               # Определения агента LangGraph и динамические инструменты
    ├── mcp-client.ts          # Общий клиент MCP (Protocol Context Model) через stdio
    ├── mock-jira-mcp-server.ts# Фиктивный Jira MCP-сервер для готовой демонстрации
    └── public/                # Статические файлы фронтенда
        ├── index.html         # Макет дашборда в стиле стекловидности
        ├── style.css          # Превосходный CSS в тёмной теме с неоном
        └── app.js             # Клиент EventSource и обновления UI
```

---

## 3. Конфигурация и переменные окружения

Создайте файл `.env` в корневой директории (автоматически создаётся при первом запуске):

```ini
# Конфигурация Express-сервера
PORT=3000

# Конфигурация OpenRouter (провайдер LLM API, совместимый с OpenAI)
OPENROUTER_API_KEY=ваш_ключ_api_openrouter_здесь
OPENROUTER_MODEL=google/gemini-2.5-flash

# Конфигурация режима Model Context Protocol (MCP)
# Если установлено true, клиент запустит локальный фиктивный Jira MCP-сервер.
# Если false — запустит официальный Atlassian Jira MCP-сервер.
USE_MOCK_JIRA=true

# Конфигурация сервера Atlassian Jira (требуется только если USE_MOCK_JIRA=false)
JIRA_URL=https://ваш-домен.atlassian.net
JIRA_EMAIL=ваш-email-jira@example.com
JIRA_API_TOKEN=ваш_токен_api_atlassian_здесь
```

---

## 4. Инструкции по настройке и запуску

### Предварительные требования
* [Node.js](https://nodejs.org/) (рекомендуется v18 или выше)
* Ключ API OpenRouter (зарегистрируйтесь бесплатно на [OpenRouter](https://openrouter.ai/))

### Шаг 1: Установка зависимостей
Выполните установку пакетов:
```bash
npm install
```

### Шаг 2: Установка ключа API OpenRouter
Откройте файл [.env](file:///.env) и добавьте ваш ключ API OpenRouter:
```ini
OPENROUTER_API_KEY=ваш_фактический_ключ_здесь
```

### Шаг 3: Запуск приложения
Запустите сервер разработки (автоматически перезагружается с помощью `tsx`):
```bash
npm run dev
```

### Шаг 4: Запуск демонстрации в браузере
Откройте браузер и перейдите по адресу:
```
http://localhost:3000
```
Нажмите **"Run Agent Run"**, чтобы увидеть полный поток выполнения агента в реальном времени: вызов фиктивного Jira-сервера, разбор ответ�� и запись резюме токен за токеном.

---

## 5. Подключение к реальному Jira MCP-серверу

Чтобы подключить агента к реальной рабочей области Atlassian Jira вместо фиктивного сервера:

1. **Получите API-токен Atlassian**:
   * Войдите в свою учётную запись Atlassian.
   * Перейдите в **Security > Create API Token**.
   * Скопируйте сгенерированный токен.
2. **Обновите ваш `.env`**:
   * Установите `USE_MOCK_JIRA=false`.
   * Укажите URL вашего Jira Cloud (например, `https://mycompany.atlassian.net`).
   * Введите зарегистрированный адрес электронной почты Jira.
   * Вставьте API-токен Atlassian.
3. **Перезапустите сервер**:
   ```bash
   npm run dev
   ```
Клиент автоматически загрузит `mcp-jira-cloud-server` через `npx` и запустит его как фоновый подпроцесс через Stdio-транспорт, подключив агента к вашей реальной очереди задач. Вы можете настроить команду и аргументы через `JIRA_MCP_COMMAND` и `JIRA_MCP_ARGS` в вашем окружении.

---

## 6. Как события LangGraph преобразуются в Server-Sent Events

В таблице ниже объясняется, как события, генерируемые в [agent.ts](file:///src/agent.ts), перехватываются в [index.ts](file:///src/index.ts) и преобразуются в SSE-пакеты:

| Событие LangGraph `streamEvents` (`v2`) | Пользовательское SSE-событие | Свойства payload | Реакция фронтенда в [app.js](file:///src/public/app.js) |
| :--- | :--- | :--- | :--- |
| `on_chain_start` (где name соответствует `"LangGraph"`) | `agent_started` | `{ message: string }` | Добавляет "⚡ Agent started" в хронологию событий, очищает консоль ответов. |
| `on_tool_start` | `tool_started` | `{ tool: string, input: object }` | Добавляет "🛠️ Calling tool..." в хронологию, перечисляет параметры инструмента (например, JQL). |
| `on_tool_end` | `tool_finished` | `{ tool: string, output: string, summary: string }` | Добавляет "✅ Tool returned..." в хронологию, показывает количество найденных ошибок. |
| `on_chat_model_stream` | `llm_token` | `{ token: string }` | Добавляет токен к накопленному текстовому буферу, анализирует простой Markdown и автоматически прокручивает. |
| `on_chain_end` (где name соответствует `"LangGraph"`) | `agent_finished` | `{ summary: string }` | Добавляет "🏁 Agent finished" в хронологию. Включает кнопки для следующего запроса. |
| (Любая пойманная ошибка выполнения узла) | `error` | `{ message: string }` | Отображает красный предупредительный текст, перечисляет детали сбоя в хронологии, сбрасывает состояние UI. |

---

## 7. Справочник реализаций кода

Прямые кликабельные ссылки для просмотра файлов кодовой базы:
* **Конфигурация пакета**: [package.json](file:///Users/artemreva/MyLocalDocuments/webinars/otus/DEV-AI-Agents/08-/demo/package.json)
* **Конфигурация TypeScript**: [tsconfig.json](file:///Users/artemreva/MyLocalDocuments/webinars/otus/DEV-AI-Agents/08-/demo/tsconfig.json)
* **Входная точка Express**: [src/index.ts](file:///Users/artemreva/MyLocalDocuments/webinars/otus/DEV-AI-Agents/08-/demo/src/index.ts)
* **Рабочий процесс агента LangGraph**: [src/agent.ts](file:///Users/artemreva/MyLocalDocuments/webinars/otus/DEV-AI-Agents/08-/demo/src/agent.ts)
* **MCP-клиент**: [src/mcp-client.ts](file:///Users/artemreva/MyLocalDocuments/webinars/otus/DEV-AI-Agents/08-/demo/src/mcp-client.ts)
* **Подпроцесс фиктивного MCP-сервера**: [src/mock-jira-mcp-server.ts](file:///Users/artemreva/MyLocalDocuments/webinars/otus/DEV-AI-Agents/08-/demo/src/mock-jira-mcp-server.ts)
* **HTML-интерфейс**: [src/public/index.html](file:///Users/artemreva/MyLocalDocuments/webinars/otus/DEV-AI-Agents/08-/demo/src/public/index.html)
* **CSS-стили**: [src/public/style.css](file:///Users/artemreva/MyLocalDocuments/webinars/otus/DEV-AI-Agents/08-/demo/src/public/style.css)
* **Клиентский скрипт**: [src/public/app.js](file:///Users/artemreva/MyLocalDocuments/webinars/otus/DEV-AI-Agents/08-/demo/src/public/app.js)
