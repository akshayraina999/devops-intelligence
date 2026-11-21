
import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Activity,
  Bot,
  Boxes,
  ChartNoAxesCombined,
  GitBranch,
  LayoutDashboard,
  Menu,
  MessageSquare,
  Plus,
  Send,
  Server,
  Settings,
  Workflow,
  Zap,
  User,
  Sparkles,
  AlertCircle,
  LoaderCircle,
} from "lucide-react";
import "./App.css";

const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8000";

const navigation = [
  { name: "Overview", icon: LayoutDashboard },
  { name: "AI Assistant", icon: Bot },
  { name: "Cluster Explorer", icon: Boxes },
  { name: "Repository Explorer", icon: GitBranch },
  { name: "CI/CD Pipelines", icon: Workflow },
  { name: "Observability", icon: ChartNoAxesCombined },
];

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
};

type ApiStatus = "checking" | "connected" | "disconnected";

const suggestedQuestions = [
  "Explain how to troubleshoot CrashLoopBackOff",
  "How do I investigate a failing Kubernetes deployment?",
  "Explain Terraform state locking",
  "How should I structure a GitOps workflow with ArgoCD?",
];

function App() {
  const [activePage, setActivePage] = useState("Overview");
  const [sidebarOpen, setSidebarOpen] = useState(true);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [apiStatus, setApiStatus] = useState<ApiStatus>("checking");
  const [modelName, setModelName] = useState("Checking model...");

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let cancelled = false;

    async function checkBackend() {
      try {
        const response = await fetch(`${API_BASE_URL}/api/v1/ai/models`);

        if (!response.ok) {
          throw new Error("Backend unavailable");
        }

        const data = await response.json();

        if (!cancelled) {
          setApiStatus("connected");
          setModelName(data.configured_model || "Ollama model");
        }
      } catch {
        if (!cancelled) {
          setApiStatus("disconnected");
          setModelName("Unavailable");
        }
      }
    }

    checkBackend();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isLoading]);

  async function sendMessage(messageText?: string) {
    const content = (messageText ?? input).trim();

    if (!content || isLoading) {
      return;
    }

    const userMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content,
    };

    const updatedMessages = [...messages, userMessage];

    setMessages(updatedMessages);
    setInput("");
    setError("");
    setIsLoading(true);

    try {
      const response = await fetch(`${API_BASE_URL}/api/v1/ai/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messages: updatedMessages.map(({ role, content }) => ({
            role,
            content,
          })),
        }),
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => null);
        throw new Error(
          errorData?.detail || `Request failed with status ${response.status}`,
        );
      }

      const data = await response.json();

      const assistantMessage: ChatMessage = {
        id: crypto.randomUUID(),
        role: "assistant",
        content: data.response,
      };

      setMessages((current) => [...current, assistantMessage]);
      setApiStatus("connected");
      setModelName(data.model || modelName);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Something went wrong.";

      setError(message);
      setApiStatus("disconnected");
    } finally {
      setIsLoading(false);
      textareaRef.current?.focus();
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    sendMessage();
  }

  function startNewChat() {
    setMessages([]);
    setInput("");
    setError("");
    textareaRef.current?.focus();
  }

  return (
    <div className="app-container">
      <aside className={`sidebar ${sidebarOpen ? "" : "collapsed"}`}>
        <div className="brand">
          <div className="brand-icon">
            <Zap size={22} />
          </div>
          {sidebarOpen && (
            <div>
              <h2>DevOps Intelligence</h2>
              <span>AI ENGINEERING PLATFORM</span>
            </div>
          )}
        </div>

        <div className="nav-label">WORKSPACE</div>

        <nav>
          {navigation.map(({ name, icon: Icon }) => (
            <button
              key={name}
              className={`nav-item ${activePage === name ? "active" : ""}`}
              onClick={() => setActivePage(name)}
              title={name}
            >
              <Icon size={19} />
              {sidebarOpen && <span>{name}</span>}
            </button>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <button className="nav-item">
            <Settings size={19} />
            {sidebarOpen && <span>Settings</span>}
          </button>

          <div className="profile">
            <div className="avatar">DI</div>
            {sidebarOpen && (
              <div>
                <strong>DevOps Engineer</strong>
                <span>Local Workspace</span>
              </div>
            )}
          </div>
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div className="top-left">
            <button
              className="icon-button"
              onClick={() => setSidebarOpen(!sidebarOpen)}
              aria-label="Toggle sidebar"
            >
              <Menu size={20} />
            </button>
            <span>Workspace / {activePage}</span>
          </div>

          <div className="top-right">
            <div className="connection">
              <span
                className={`status-dot ${
                  apiStatus === "connected"
                    ? "status-connected"
                    : apiStatus === "disconnected"
                      ? "status-disconnected"
                      : ""
                }`}
              />
              {apiStatus === "connected"
                ? "AI Connected"
                : apiStatus === "checking"
                  ? "Connecting..."
                  : "AI Disconnected"}
            </div>
            <div className="avatar">DI</div>
          </div>
        </header>

        <div className="page-content">
          {activePage === "Overview" ? (
            <>
              <div className="page-heading">
                <div>
                  <h1>Infrastructure Overview</h1>
                  <p>
                    Your AI-powered DevOps command center. Monitor and
                    understand your infrastructure.
                  </p>
                </div>

                <div className="environment-tag">
                  <span className="status-dot" />
                  LOCAL DEVELOPMENT
                </div>
              </div>

              <section className="stats-grid">
                <StatCard
                  icon={<Server />}
                  label="Kubernetes Clusters"
                  value="--"
                  detail="Not connected"
                />
                <StatCard
                  icon={<Boxes />}
                  label="Running Pods"
                  value="--"
                  detail="Awaiting cluster connection"
                />
                <StatCard
                  icon={<Activity />}
                  label="Active Incidents"
                  value="--"
                  detail="Monitoring not connected"
                />
                <StatCard
                  icon={<GitBranch />}
                  label="Pipelines"
                  value="--"
                  detail="GitLab not connected"
                />
              </section>

              <section className="dashboard-grid">
                <div className="panel welcome-panel">
                  <div className="panel-heading">
                    <div className="panel-icon">
                      <Bot />
                    </div>
                    <span className="panel-tag">AI POWERED</span>
                  </div>

                  <h2>Meet your DevOps AI Assistant</h2>
                  <p>
                    Ask questions about Kubernetes, Terraform, Helm, CI/CD
                    pipelines and application health. Your AI assistant will
                    investigate and explain.
                  </p>

                  <button
                    className="primary-button"
                    onClick={() => setActivePage("AI Assistant")}
                  >
                    <MessageSquare size={17} />
                    Open AI Assistant
                  </button>
                </div>

                <div className="panel services-panel">
                  <h3>Platform Components</h3>
                  <Service
                    name="Frontend"
                    technology="React + TypeScript"
                    status="READY"
                  />
                  <Service
                    name="AI Backend"
                    technology="Python + FastAPI"
                    status="READY"
                  />
                  <Service
                    name="DevOps Engine"
                    technology="Golang"
                    status="PLANNED"
                  />
                  <Service
                    name="LLM Runtime"
                    technology="Ollama"
                    status="READY"
                  />
                  <Service
                    name="Infrastructure"
                    technology="Minikube"
                    status="PLANNED"
                  />
                </div>
              </section>

              <section className="panel activity-panel">
                <div className="section-heading">
                  <h3>Development Roadmap</h3>
                  <span>PROJECT PROGRESS</span>
                </div>

                {[
                  ["Frontend Dashboard", "In progress"],
                  ["AI Agent Backend", "Completed"],
                  ["Go DevOps Engine", "Pending"],
                  ["Kubernetes Integration", "Pending"],
                  ["Observability Integration", "Pending"],
                ].map(([name, status], index) => (
                  <div className="roadmap-row" key={name}>
                    <div className="roadmap-number">{index + 1}</div>
                    <strong>{name}</strong>
                    <span
                      className={
                        status === "Completed"
                          ? "completed-status"
                          : index === 0
                            ? "progress-status"
                            : "pending-status"
                      }
                    >
                      {status}
                    </span>
                  </div>
                ))}
              </section>
            </>
          ) : activePage === "AI Assistant" ? (
            <section className="chat-workspace">
              <div className="chat-header">
                <div>
                  <div className="chat-title">
                    <div className="chat-title-icon">
                      <Bot size={21} />
                    </div>
                    <div>
                      <h1>AI Assistant</h1>
                      <p>Your local DevOps and SRE engineering assistant</p>
                    </div>
                  </div>
                </div>

                <button
                  className="new-chat-button"
                  onClick={startNewChat}
                  disabled={isLoading}
                >
                  <Plus size={16} />
                  New Chat
                </button>
              </div>

              <div className="model-bar">
                <div className="model-info">
                  <Sparkles size={15} />
                  <span>{modelName}</span>
                </div>
                <span
                  className={`model-status ${
                    apiStatus === "connected"
                      ? "model-online"
                      : apiStatus === "disconnected"
                        ? "model-offline"
                        : ""
                  }`}
                >
                  <span className="status-dot" />
                  {apiStatus === "connected"
                    ? "CONNECTED"
                    : apiStatus === "checking"
                      ? "CHECKING"
                      : "DISCONNECTED"}
                </span>
              </div>

              <div className="chat-messages">
                {messages.length === 0 ? (
                  <div className="chat-empty-state">
                    <div className="empty-state-icon">
                      <Bot size={30} />
                    </div>
                    <h2>How can I help with your infrastructure?</h2>
                    <p>
                      Ask a DevOps question or investigate an issue. I'll
                      provide technical explanations and practical
                      troubleshooting steps.
                    </p>

                    <div className="suggestion-grid">
                      {suggestedQuestions.map((question) => (
                        <button
                          className="suggestion-card"
                          key={question}
                          onClick={() => sendMessage(question)}
                          disabled={isLoading}
                        >
                          <span>{question}</span>
                          <Send size={14} />
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="message-list">
                    {messages.map((message) => (
                      <div
                        className={`message-row ${message.role}`}
                        key={message.id}
                      >
                        <div className="message-avatar">
                          {message.role === "assistant" ? (
                            <Bot size={17} />
                          ) : (
                            <User size={17} />
                          )}
                        </div>

                        <div className="message-content">
                          <div className="message-author">
                            {message.role === "assistant"
                              ? "DevOps Intelligence"
                              : "You"}
                          </div>

                          <div className="markdown-content">
                            {message.role === "assistant" ? (
                              <ReactMarkdown remarkPlugins={[remarkGfm]}>
                                {message.content}
                              </ReactMarkdown>
                            ) : (
                              <p>{message.content}</p>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}

                    {isLoading && (
                      <div className="message-row assistant">
                        <div className="message-avatar">
                          <Bot size={17} />
                        </div>
                        <div className="message-content">
                          <div className="message-author">
                            DevOps Intelligence
                          </div>
                          <div className="thinking-indicator">
                            <LoaderCircle size={16} className="spin" />
                            Generating response with {modelName}...
                          </div>
                        </div>
                      </div>
                    )}

                    <div ref={messagesEndRef} />
                  </div>
                )}
              </div>

              {error && (
                <div className="chat-error">
                  <AlertCircle size={17} />
                  <span>{error}</span>
                  <button onClick={() => setError("")}>Dismiss</button>
                </div>
              )}

              <form className="chat-composer" onSubmit={handleSubmit}>
                <textarea
                  ref={textareaRef}
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      if (!isLoading) sendMessage();
                    }
                  }}
                  placeholder="Ask anything about Kubernetes, AWS, Terraform, CI/CD..."
                  rows={2}
                  disabled={isLoading}
                />

                <div className="composer-footer">
                  <span>
                    <span className="read-only-indicator" />
                    Read-only AI assistant · Shift + Enter for new line
                  </span>

                  <button
                    type="submit"
                    className="send-button"
                    disabled={!input.trim() || isLoading}
                    aria-label="Send message"
                  >
                    {isLoading ? (
                      <LoaderCircle size={17} className="spin" />
                    ) : (
                      <Send size={17} />
                    )}
                    Send
                  </button>
                </div>
              </form>

              <div className="chat-disclaimer">
                AI responses may contain errors. Infrastructure data is not
                connected yet; verify recommendations before using them.
              </div>
            </section>
          ) : (
            <div className="page-heading">
              <div>
                <h1>{activePage}</h1>
                <p>
                  This module will be implemented and connected to the backend
                  during our development phases.
                </p>
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

function StatCard({
  icon,
  label,
  value,
  detail,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  detail: string;
}) {
  return (
    <div className="stat-card">
      <div className="stat-icon">{icon}</div>
      <span>{label}</span>
      <h2>{value}</h2>
      <p>{detail}</p>
    </div>
  );
}

function Service({
  name,
  technology,
  status,
}: {
  name: string;
  technology: string;
  status: "READY" | "PLANNED";
}) {
  return (
    <div className="service-row">
      <div
        className={`service-indicator ${
          status === "READY" ? "service-ready" : ""
        }`}
      />
      <div>
        <strong>{name}</strong>
        <span>{technology}</span>
      </div>
      <span
        className={`configured-tag ${
          status === "READY" ? "configured-ready" : ""
        }`}
      >
        {status}
      </span>
    </div>
  );
}

export default App;
