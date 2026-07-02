# A2A (Agent-to-Agent) Protocol и Схема Взаимодействия

В этом документе описывается ручная реализация протокола взаимодействия агентов (A2A Handoff) в проекте.

---

## 1. Sequence Diagram (Последовательность вызовов)

Диаграмма ниже показывает полный цикл обработки запроса от UI до выполнения конкретного агента и трансляции результатов по SSE.

```mermaid
sequenceDiagram
    autonumber
    actor User as Пользователь / UI
    participant API as Express API (/api/chat)
    participant SSE as SSE Stream (/api/events)
    participant Disp as Agent A (Dispatcher LLM)
    participant LG as Agent B (Jira Analyst LangGraph)
    participant MCP as Jira MCP Server

    %% Шаг 1: Подключение к SSE
    User->>SSE: GET /api/events (Подключение)
    SSE-->>User: event: setup { clientId }

    %% Шаг 2: Отправка запроса
    User->>API: POST /api/chat { clientId, prompt }
    API-->>User: HTTP 202 Accepted (Асинхронный запуск)
    API->>SSE: event: agent_started { message }

    %% Шаг 3: Классификация и маршрутизация (Agent A)
    API->>Disp: decideDispatcherRoute(dispatcherModel, prompt)
    Note over Disp: Оценивает намерение пользователя<br/>(требуется ли Jira или обычный Q&A)
    Disp-->>API: { route: "jira_analyst" | "dispatcher_direct", reason }

    %% Шаг 4: Имитация A2A Handoff через ручные конверты
    Note over API: Формирование A2A Envelope локально
    API->>SSE: event: a2a_handoff_started (Envelope: handoff_request)
    API->>SSE: event: a2a_handoff_completed (Envelope: handoff_result)

    %% Шаг 5: Ветвление в зависимости от маршрута
    alt route == dispatcher_direct (Ответ дает Dispatcher)
        API->>Disp: streamDispatcherReply(dispatcherModel, prompt)
        loop Стриминг токенов
            Disp-->>API: chunk
            API->>SSE: event: llm_token { token }
        end
        API->>SSE: event: agent_finished { summary }

    else route == jira_analyst (Передача контроля Jira Analyst)
        API->>LG: agent.streamEvents(messages)
        loop Стриминг шагов графа LangGraph
            alt Событие on_tool_start
                LG->>SSE: event: tool_started { tool, input }
            else Вызов MCP-инструмента
                LG->>MCP: callTool(name, args)
                MCP-->>LG: mcpResult
            else Событие on_tool_end
                LG->>SSE: event: tool_finished { tool, output, summary }
            else Событие on_chat_model_stream (Токены LLM)
                LG->>SSE: event: llm_token { token }
            end
        end
        LG-->>API: on_chain_end (Завершение цепочки)
        API->>SSE: event: agent_finished { summary }
    end
```

---

## 2. Block Diagram (Схема архитектурных блоков)

Схема показывает, как связаны компоненты системы и как запросы распределяются между агентами.

```mermaid
flowchart TD
    UI[Browser UI] -->|1. GET /api/events| SSE[SSE Connection Endpoint]
    SSE -->|2. setup: clientId| UI

    UI -->|3. POST /api/chat| API[Express App /api/chat]
    API -->|4. HTTP 202 Accepted| UI

    subgraph Backend [Сервер Express]
        API -->|5. Маршрутизация| DispatcherRoute[decideDispatcherRoute]
        
        subgraph AgentA [Agent A: Dispatcher]
            DispatcherRoute -->|Запрос к LLM| DispLLM[OpenRouter / Gemini 2.5]
        end

        DispatcherRoute -->|6. Формирование A2AEnvelope| Handoff[A2A Handoff Events]
        Handoff -->|SSE: a2a_handoff_started| SSE
        Handoff -->|SSE: a2a_handoff_completed| SSE

        Handoff -->|7. Ветвление| RouteDecision{Выбранный Route}
        
        %% Ветка Direct
        RouteDecision -->|dispatcher_direct| DirectReply[streamDispatcherReply]
        DirectReply -->|SSE: llm_token| SSE
        DirectReply -->|SSE: agent_finished| SSE

        %% Ветка Jira
        RouteDecision -->|jira_analyst| LangGraphAgent[LangGraph Agent Runtime]
        
        subgraph AgentB [Agent B: Jira Analyst]
            LangGraphAgent -->|Поиск / Изменение| MCPClient[Jira MCP Client]
        end
    end

    subgraph External [Внешние интеграции]
        MCPClient -->|JSON-RPC| MCPServer[Jira MCP Cloud Server]
    end

    LangGraphAgent -->|SSE: tool_started / tool_finished| SSE
    LangGraphAgent -->|SSE: llm_token| SSE
    LangGraphAgent -->|SSE: agent_finished| SSE
```


---

## 3. Концептуальная схема (Простое объяснение A2A)

Если описать работу A2A протокола в этом проекте максимально просто:

```mermaid
flowchart TD
    User([Пользователь]) -->|1. Задает вопрос| Disp[Агент А: Диспетчер]
    Disp -->|2. Решает, кто решает задачу| Route{Нужна Jira?}
    
    Route -->|Нет: Отвечает сам| Disp
    Route -->|Да: Передает задачу| Analyst[Агент Б: Jira-Аналитик]
    
    %% SSE Handoff оповещение
    Disp -.->|3. SSE: Я передаю ход Агенту Б| UI[Браузер пользователя]
    Analyst -.->|4. SSE: Я принял ход, работаю с Jira| UI
```

**Суть "ручной" реализации:**
1. **Агент А (Диспетчер)** получает запрос, анализирует его и делает выбор.
2. Программа упаковывает метаданные о передаче задачи в стандартизированный конверт (`A2AEnvelope`).
3. Конверт отсылается в UI по SSE, чтобы пользователь наглядно видел статус: *"Агент А передал задачу Агенту Б (Jira-Аналитику)"*.
4. Запускается **Агент Б (Jira-Аналитик)** на базе LangGraph, который общается с Jira через MCP и возвращает итоговый ответ.

---

## 4. Структура A2A протокола (Конверта)

Обмен сообщениями между агентами эмулируется с помощью структуры `A2AEnvelope`, объявленной в [src/agent.ts](file:///Users/artemreva/MyLocalDocuments/webinars/otus/DEV-AI-Agents/09-/demo/src/agent.ts#L69-L81):

```typescript
export interface A2AEnvelope {
  messageId: string;   // Уникальный ID сообщения
  traceId: string;     // Сквозной ID транзакции (для отслеживания цепочки)
  fromAgent: string;   // Отправитель (например, "agent_dispatcher")
  toAgent: string;     // Получатель (например, "agent_jira_analyst")
  type: "handoff_request" | "handoff_result"; // Стадия передачи хода
  payload: {
    prompt: string;    // Исходный текст запроса пользователя
    route: A2ARoute;   // Выбранный маршрут ("jira_analyst" | "dispatcher_direct")
    reason: string;    // Обоснование выбора маршрута моделью-диспетчером
  };
  timestamp: string;   // Время отправки конверта
}
```

Все эти данные транслируются фронтенду по каналу Server-Sent Events (SSE) в виде событий `a2a_handoff_started` и `a2a_handoff_completed`, позволяя UI визуализировать переход хода (handoff) от диспетчера к аналитику в реальном времени.
