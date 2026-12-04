import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Boxes,
  RefreshCw,
  Search,
  Server,
  Unplug,
  X,
} from "lucide-react";

import {
  getClusterEvents,
  getClusterNamespaces,
  getClusterNodes,
  getClusterPods,
  getClusterResources,
  getClusterWorkloads,
  type ClusterEvent,
  type ClusterNamespace,
  type ClusterNode,
  type ClusterPod,
  type ClusterResourcesSummary,
  type ClusterStatus,
  type NodeResourceUsage,
  type WorkloadInfo,
} from "../services/devopsApi";
import { PodInspectorPanel } from "./PodInspectorPanel";
import { MetricCard, StateNotice, StatusBadge, type SemanticTone } from "./ui";

type ExplorerTab =
  | "pods"
  | "workloads"
  | "nodes"
  | "resources"
  | "events"
  | "namespaces";
type PodFilter = "all" | "unhealthy" | "running" | "pending" | "failed";
type WorkloadFilter =
  | "all"
  | "degraded"
  | "Deployment"
  | "StatefulSet"
  | "ReplicaSet";
type EventFilter = "all" | "warning" | "normal";

interface ClusterExplorerProps {
  selectedContext: string;
  selectedCluster?: ClusterStatus;
  clusterLoading: boolean;
  onRefreshClusters?: () => void;
  onInvestigatePod?: (pod: ClusterPod) => void;
}

const iconProps = { size: 16, strokeWidth: 1.5 } as const;
const actionIconProps = { size: 14, strokeWidth: 1.5 } as const;

export function isPodUnhealthy(pod: ClusterPod): boolean {
  if (pod.phase === "Succeeded") {
    return false;
  }
  if (pod.phase !== "Running") {
    return true;
  }
  if (pod.ready_containers < pod.total_containers) {
    return true;
  }
  return Boolean(pod.issues && pod.issues.length > 0);
}

function formatTimestamp(iso?: string): string {
  if (!iso) return "--";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function podTone(pod: ClusterPod): SemanticTone {
  if (pod.phase === "Failed" || (pod.issues && pod.issues.length > 0)) {
    return "bad";
  }
  if (isPodUnhealthy(pod) || pod.phase === "Pending") {
    return "warn";
  }
  if (pod.phase === "Running") {
    return "ok";
  }
  return "neutral";
}

function workloadTone(status: string): SemanticTone {
  if (status === "Healthy") return "ok";
  if (status === "Degraded") return "bad";
  return "neutral";
}

function usageTone(pct: number): "ok" | "warn" | "bad" {
  if (pct >= 85) return "bad";
  if (pct >= 70) return "warn";
  return "ok";
}

function formatCpuMillis(millis?: number): string {
  if (millis === undefined || millis === null) return "--";
  if (millis === 0) return "0m";
  if (millis < 1000) return `${millis}m`;
  return `${(millis / 1000).toFixed(2)}c`;
}

function formatMemoryBytes(bytes?: number): string {
  if (bytes === undefined || bytes === null) return "--";
  if (bytes === 0) return "0 B";
  const gib = 1024 * 1024 * 1024;
  const mib = 1024 * 1024;
  if (bytes >= gib) return `${(bytes / gib).toFixed(2)} GiB`;
  if (bytes >= mib) return `${(bytes / mib).toFixed(1)} MiB`;
  return `${Math.round(bytes / 1024)} KiB`;
}

function usagePercent(used: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((used / total) * 100)));
}

export function ClusterExplorer({
  selectedContext,
  selectedCluster,
  clusterLoading,
  onRefreshClusters,
  onInvestigatePod,
}: ClusterExplorerProps) {
  const [activeTab, setActiveTab] = useState<ExplorerTab>("pods");
  const [selectedNamespace, setSelectedNamespace] = useState("");
  const [selectedNodeFilter, setSelectedNodeFilter] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [podFilter, setPodFilter] = useState<PodFilter>("all");
  const [workloadFilter, setWorkloadFilter] = useState<WorkloadFilter>("all");
  const [eventFilter, setEventFilter] = useState<EventFilter>("all");
  const [selectedPodKey, setSelectedPodKey] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const [nodes, setNodes] = useState<ClusterNode[]>([]);
  const [namespaces, setNamespaces] = useState<ClusterNamespace[]>([]);
  const [pods, setPods] = useState<ClusterPod[]>([]);
  const [workloads, setWorkloads] = useState<WorkloadInfo[]>([]);
  const [events, setEvents] = useState<ClusterEvent[]>([]);
  const [resources, setResources] = useState<ClusterResourcesSummary | null>(
    null,
  );

  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [lastUpdated, setLastUpdated] = useState<string>("");

  const isClusterDisconnected = Boolean(
    selectedCluster && !selectedCluster.connected,
  );

  const fetchClusterResources = useCallback(
    async (
      context: string,
      namespace: string,
      options: { includeClusterWide: boolean; isRefresh: boolean },
    ) => {
      if (!context) return;

      if (options.isRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }

      try {
        const requests: [
          Promise<ClusterPod[]>,
          Promise<WorkloadInfo[]>,
          Promise<ClusterEvent[]>,
          Promise<ClusterResourcesSummary>,
          Promise<ClusterNode[]> | null,
          Promise<ClusterNamespace[]> | null,
        ] = [
          getClusterPods(context, namespace || undefined),
          getClusterWorkloads(context, namespace || undefined),
          getClusterEvents(context, namespace || undefined),
          getClusterResources(context, namespace || undefined),
          options.includeClusterWide ? getClusterNodes(context) : null,
          options.includeClusterWide ? getClusterNamespaces(context) : null,
        ];

        const [
          podsRes,
          workloadsRes,
          eventsRes,
          resourcesRes,
          nodesRes,
          namespacesRes,
        ] = await Promise.allSettled(
          requests.map((req) => req ?? Promise.resolve(null)),
        );

        const errors: string[] = [];

        if (podsRes.status === "fulfilled" && podsRes.value) {
          setPods(podsRes.value as ClusterPod[]);
        } else if (podsRes.status === "rejected") {
          errors.push(
            podsRes.reason instanceof Error
              ? podsRes.reason.message
              : "Failed to load pods",
          );
        }

        if (workloadsRes.status === "fulfilled" && workloadsRes.value) {
          setWorkloads(workloadsRes.value as WorkloadInfo[]);
        } else if (workloadsRes.status === "rejected") {
          errors.push(
            workloadsRes.reason instanceof Error
              ? workloadsRes.reason.message
              : "Failed to load workloads",
          );
        }

        if (eventsRes.status === "fulfilled" && eventsRes.value) {
          setEvents(eventsRes.value as ClusterEvent[]);
        } else if (eventsRes.status === "rejected") {
          errors.push(
            eventsRes.reason instanceof Error
              ? eventsRes.reason.message
              : "Failed to load events",
          );
        }

        if (resourcesRes.status === "fulfilled" && resourcesRes.value) {
          setResources(resourcesRes.value as ClusterResourcesSummary);
        } else if (resourcesRes.status === "rejected") {
          errors.push(
            resourcesRes.reason instanceof Error
              ? resourcesRes.reason.message
              : "Failed to load resource usage",
          );
        }

        if (options.includeClusterWide) {
          if (nodesRes.status === "fulfilled" && nodesRes.value) {
            setNodes(nodesRes.value as ClusterNode[]);
          } else if (nodesRes.status === "rejected") {
            errors.push(
              nodesRes.reason instanceof Error
                ? nodesRes.reason.message
                : "Failed to load nodes",
            );
          }

          if (namespacesRes.status === "fulfilled" && namespacesRes.value) {
            setNamespaces(namespacesRes.value as ClusterNamespace[]);
          } else if (namespacesRes.status === "rejected") {
            errors.push(
              namespacesRes.reason instanceof Error
                ? namespacesRes.reason.message
                : "Failed to load namespaces",
            );
          }
        }

        const uniqueErrors = Array.from(new Set(errors));
        setError(uniqueErrors.length > 0 ? uniqueErrors.join(" · ") : "");
        setLastUpdated(
          new Date().toLocaleTimeString(undefined, {
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
          }),
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [],
  );

  // Reset namespace, node filter, and pod selection when context changes.
  useEffect(() => {
    setSelectedNamespace("");
    setSelectedNodeFilter("");
    setSelectedPodKey(null);
    setNodes([]);
    setNamespaces([]);
    setPods([]);
    setWorkloads([]);
    setEvents([]);
    setResources(null);
    setError("");
  }, [selectedContext]);

  // Reset pagination when filters, tab, or scope change.
  useEffect(() => {
    setPage(1);
  }, [
    activeTab,
    searchQuery,
    podFilter,
    workloadFilter,
    eventFilter,
    selectedContext,
    selectedNamespace,
    selectedNodeFilter,
    pageSize,
  ]);

  // Load cluster data only when the selected context is connected.
  useEffect(() => {
    if (!selectedContext || isClusterDisconnected) return;
    fetchClusterResources(selectedContext, selectedNamespace, {
      includeClusterWide: true,
      isRefresh: false,
    });
  }, [
    selectedContext,
    selectedNamespace,
    isClusterDisconnected,
    fetchClusterResources,
  ]);

  const handleRefreshAll = () => {
    onRefreshClusters?.();
    if (selectedContext && !isClusterDisconnected) {
      fetchClusterResources(selectedContext, selectedNamespace, {
        includeClusterWide: true,
        isRefresh: true,
      });
    }
  };

  const unhealthyPodsCount = useMemo(
    () => pods.filter(isPodUnhealthy).length,
    [pods],
  );

  const healthyWorkloadsCount = useMemo(
    () => workloads.filter((w) => w.status === "Healthy").length,
    [workloads],
  );

  const degradedWorkloadsCount = useMemo(
    () => workloads.filter((w) => w.status === "Degraded").length,
    [workloads],
  );

  const warningEventsCount = useMemo(
    () => events.filter((e) => e.type.toLowerCase() === "warning").length,
    [events],
  );

  const readyNodesCount = useMemo(
    () => nodes.filter((n) => n.status === "Ready").length,
    [nodes],
  );

  const nodeResourcesByName = useMemo(() => {
    const map = new Map<string, NodeResourceUsage>();
    for (const item of resources?.nodes ?? []) {
      map.set(item.name, item);
    }
    return map;
  }, [resources]);

  const podLookup = useMemo(() => {
    const map = new Map<string, ClusterPod>();
    for (const pod of pods) {
      map.set(`${pod.namespace}/${pod.name}`, pod);
    }
    return map;
  }, [pods]);

  const namespaceStats = useMemo(() => {
    const stats = new Map<
      string,
      { pods: number; unhealthyPods: number; workloads: number; warnings: number }
    >();
    if (selectedNamespace !== "") return stats;

    const ensure = (ns: string) => {
      let entry = stats.get(ns);
      if (!entry) {
        entry = { pods: 0, unhealthyPods: 0, workloads: 0, warnings: 0 };
        stats.set(ns, entry);
      }
      return entry;
    };

    for (const pod of pods) {
      const entry = ensure(pod.namespace);
      entry.pods += 1;
      if (isPodUnhealthy(pod)) entry.unhealthyPods += 1;
    }
    for (const w of workloads) {
      ensure(w.namespace).workloads += 1;
    }
    for (const ev of events) {
      if (ev.type.toLowerCase() === "warning") {
        ensure(ev.namespace).warnings += 1;
      }
    }
    return stats;
  }, [selectedNamespace, pods, workloads, events]);

  const normalizedSearch = searchQuery.trim().toLowerCase();

  const filteredPods = useMemo(() => {
    const list = pods.filter((pod) => {
      if (selectedNodeFilter && pod.node_name !== selectedNodeFilter) {
        return false;
      }
      if (podFilter === "unhealthy" && !isPodUnhealthy(pod)) return false;
      if (podFilter === "running" && pod.phase !== "Running") return false;
      if (podFilter === "pending" && pod.phase !== "Pending") return false;
      if (podFilter === "failed" && pod.phase !== "Failed") return false;

      if (!normalizedSearch) return true;

      return [
        pod.name,
        pod.namespace,
        pod.node_name,
        pod.phase,
        pod.reason ?? "",
        ...(pod.issues ?? []),
      ]
        .join(" ")
        .toLowerCase()
        .includes(normalizedSearch);
    });

    return [...list].sort((a, b) => {
      const ua = isPodUnhealthy(a) ? 0 : 1;
      const ub = isPodUnhealthy(b) ? 0 : 1;
      if (ua !== ub) return ua - ub;
      if (a.restarts !== b.restarts) return b.restarts - a.restarts;
      return a.name.localeCompare(b.name);
    });
  }, [pods, selectedNodeFilter, podFilter, normalizedSearch]);

  const filteredWorkloads = useMemo(() => {
    const list = workloads.filter((workload) => {
      if (workloadFilter === "degraded" && workload.status !== "Degraded") {
        return false;
      }
      if (
        workloadFilter !== "all" &&
        workloadFilter !== "degraded" &&
        workload.kind !== workloadFilter
      ) {
        return false;
      }
      if (!normalizedSearch) return true;

      return [
        workload.name,
        workload.namespace,
        workload.kind,
        workload.status,
        ...(workload.images ?? []),
        ...(workload.issues ?? []),
      ]
        .join(" ")
        .toLowerCase()
        .includes(normalizedSearch);
    });

    const rank = (status: string) =>
      status === "Degraded" ? 0 : status === "Healthy" ? 1 : 2;
    return [...list].sort((a, b) => {
      const diff = rank(a.status) - rank(b.status);
      if (diff !== 0) return diff;
      return a.name.localeCompare(b.name);
    });
  }, [workloads, workloadFilter, normalizedSearch]);

  const filteredNodes = useMemo(() => {
    const list = !normalizedSearch
      ? nodes
      : nodes.filter((node) =>
          [
            node.name,
            node.status,
            node.version,
            node.internal_ip,
            node.os_image,
            node.architecture,
            ...node.roles,
          ]
            .join(" ")
            .toLowerCase()
            .includes(normalizedSearch),
        );

    return [...list].sort((a, b) => {
      const ra = a.status === "Ready" ? 1 : 0;
      const rb = b.status === "Ready" ? 1 : 0;
      if (ra !== rb) return ra - rb;
      return a.name.localeCompare(b.name);
    });
  }, [nodes, normalizedSearch]);

  const filteredEvents = useMemo(() => {
    const list = events.filter((event) => {
      if (eventFilter === "warning" && event.type.toLowerCase() !== "warning") {
        return false;
      }
      if (eventFilter === "normal" && event.type.toLowerCase() !== "normal") {
        return false;
      }
      if (!normalizedSearch) return true;

      return [
        event.namespace,
        event.type,
        event.reason,
        event.message,
        event.object_kind,
        event.object_name,
      ]
        .join(" ")
        .toLowerCase()
        .includes(normalizedSearch);
    });

    return [...list].sort((a, b) => {
      const wa = a.type.toLowerCase() === "warning" ? 0 : 1;
      const wb = b.type.toLowerCase() === "warning" ? 0 : 1;
      return wa - wb;
    });
  }, [events, eventFilter, normalizedSearch]);

  const filteredNamespaces = useMemo(() => {
    if (!normalizedSearch) return namespaces;
    return namespaces.filter((ns) =>
      [ns.name, ns.status].join(" ").toLowerCase().includes(normalizedSearch),
    );
  }, [namespaces, normalizedSearch]);

  const filteredResourcePods = useMemo(() => {
    const list = resources?.pods ?? [];
    return list.filter((pod) => {
      if (selectedNodeFilter && pod.node_name !== selectedNodeFilter) {
        return false;
      }
      if (!normalizedSearch) return true;
      return [pod.name, pod.namespace, pod.node_name ?? ""]
        .join(" ")
        .toLowerCase()
        .includes(normalizedSearch);
    });
  }, [resources, selectedNodeFilter, normalizedSearch]);

  const activeItemsCount = useMemo(() => {
    switch (activeTab) {
      case "pods":
        return filteredPods.length;
      case "workloads":
        return filteredWorkloads.length;
      case "nodes":
        return filteredNodes.length;
      case "resources":
        return filteredResourcePods.length;
      case "events":
        return filteredEvents.length;
      case "namespaces":
        return filteredNamespaces.length;
    }
  }, [
    activeTab,
    filteredPods.length,
    filteredWorkloads.length,
    filteredNodes.length,
    filteredResourcePods.length,
    filteredEvents.length,
    filteredNamespaces.length,
  ]);

  const totalPages = Math.max(1, Math.ceil(activeItemsCount / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageStart = (safePage - 1) * pageSize;
  const pageEnd = pageStart + pageSize;

  const pagedPods = useMemo(
    () => filteredPods.slice(pageStart, pageEnd),
    [filteredPods, pageStart, pageEnd],
  );
  const pagedWorkloads = useMemo(
    () => filteredWorkloads.slice(pageStart, pageEnd),
    [filteredWorkloads, pageStart, pageEnd],
  );
  const pagedNodes = useMemo(
    () => filteredNodes.slice(pageStart, pageEnd),
    [filteredNodes, pageStart, pageEnd],
  );
  const pagedResourcePods = useMemo(
    () => filteredResourcePods.slice(pageStart, pageEnd),
    [filteredResourcePods, pageStart, pageEnd],
  );
  const pagedEvents = useMemo(
    () => filteredEvents.slice(pageStart, pageEnd),
    [filteredEvents, pageStart, pageEnd],
  );
  const pagedNamespaces = useMemo(
    () => filteredNamespaces.slice(pageStart, pageEnd),
    [filteredNamespaces, pageStart, pageEnd],
  );

  const selectedPod = useMemo(() => {
    if (!selectedPodKey) return null;
    return podLookup.get(selectedPodKey) ?? null;
  }, [podLookup, selectedPodKey]);

  const selectedPodEvents = useMemo(() => {
    if (!selectedPod) return [];
    return events.filter(
      (event) =>
        event.object_kind === "Pod" &&
        event.object_name === selectedPod.name &&
        event.namespace === selectedPod.namespace,
    );
  }, [events, selectedPod]);

  if (!selectedContext) {
    return (
      <div className="explorer">
        <div className="page-head">
          <div>
            <h1>Kubernetes Explorer</h1>
            <p>
              {clusterLoading
                ? "Discovering Kubernetes contexts"
                : "No Kubernetes context configured"}
            </p>
          </div>
          {onRefreshClusters && (
            <div className="page-head-actions">
              <button
                type="button"
                className="secondary"
                onClick={onRefreshClusters}
              >
                <RefreshCw {...iconProps} />
                Retry
              </button>
            </div>
          )}
        </div>

        <div className="panel explorer-connection-panel">
          {clusterLoading ? (
            <StateNotice variant="loading">
              Waiting for the Go DevOps engine to discover kubeconfig contexts
            </StateNotice>
          ) : (
            <StateNotice variant="empty" icon={<Boxes {...iconProps} />}>
              Start Minikube or configure a kubeconfig context and ensure the Go
              DevOps engine is running on port 8080.
            </StateNotice>
          )}
        </div>
      </div>
    );
  }

  if (isClusterDisconnected) {
    return (
      <div className="explorer">
        <div className="page-head">
          <div>
            <h1>Kubernetes Explorer</h1>
            <p>
              Context <span className="mono">{selectedContext}</span> requires an
              active cluster connection
            </p>
          </div>

          <div className="page-head-actions">
            <StatusBadge tone="bad" dot>
              Unreachable
            </StatusBadge>
            <button
              type="button"
              className="secondary"
              onClick={handleRefreshAll}
            >
              <RefreshCw {...iconProps} />
              Retry connection
            </button>
          </div>
        </div>

        <StateNotice
          variant="warn"
          icon={<Unplug {...iconProps} />}
          action={
            <button
              type="button"
              className="table-action"
              onClick={handleRefreshAll}
            >
              Retry
            </button>
          }
        >
          Unable to reach Kubernetes API server for {selectedContext}
          {selectedCluster?.server ? ` (${selectedCluster.server})` : ""}
          {selectedCluster?.error ? ` — ${selectedCluster.error}` : ""}
        </StateNotice>

        <section className="panel explorer-connection-panel">
          <div className="connection-details-grid">
            <div>
              <span className="meta">Context</span>
              <strong className="mono">{selectedContext}</strong>
            </div>
            <div>
              <span className="meta">API server</span>
              <strong className="mono">
                {selectedCluster?.server || "Not specified"}
              </strong>
            </div>
            <div>
              <span className="meta">Data source status</span>
              <span className="cell-muted">
                No telemetry is displayed while the cluster API is unreachable
              </span>
            </div>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="explorer">
      <div className="page-head">
        <div>
          <h1>Kubernetes Explorer</h1>
          <p>
            Read-only cluster operations for{" "}
            <span className="mono">{selectedContext}</span>
            {selectedCluster?.kubernetes_version
              ? ` · ${selectedCluster.kubernetes_version}`
              : ""}
            {selectedCluster?.platform ? ` · ${selectedCluster.platform}` : ""}
          </p>
        </div>

        <div className="page-head-actions">
          {lastUpdated && (
            <span className="meta mono tabular">Updated {lastUpdated}</span>
          )}

          <div className="explorer-namespace-select">
            <label htmlFor="explorer-namespace">Namespace</label>
            <select
              id="explorer-namespace"
              value={selectedNamespace}
              onChange={(event) => {
                setSelectedNamespace(event.target.value);
                setSelectedPodKey(null);
              }}
            >
              <option value="">All namespaces</option>
              {namespaces.map((ns) => (
                <option key={ns.name} value={ns.name}>
                  {ns.name}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            className="secondary"
            onClick={handleRefreshAll}
            disabled={loading || refreshing}
          >
            <RefreshCw
              {...iconProps}
              className={refreshing ? "spin" : undefined}
            />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <StateNotice
          variant="error"
          action={
            <button
              type="button"
              className="table-action"
              onClick={handleRefreshAll}
            >
              Retry
            </button>
          }
        >
          {error}
        </StateNotice>
      )}

      <section className="stats explorer-stats">
        <MetricCard
          label="Nodes ready"
          value={nodes.length > 0 ? `${readyNodesCount}/${nodes.length}` : "--"}
          meta="Cluster compute nodes"
          tone={
            nodes.length > 0 && readyNodesCount < nodes.length
              ? "bad"
              : "neutral"
          }
        />

        <MetricCard
          label="Workloads healthy"
          value={
            workloads.length > 0
              ? `${healthyWorkloadsCount}/${workloads.length}`
              : loading
                ? "--"
                : "0"
          }
          meta={`${degradedWorkloadsCount.toLocaleString()} degraded`}
          tone={degradedWorkloadsCount > 0 ? "warn" : "neutral"}
        />

        <MetricCard
          label="Unhealthy pods"
          value={loading ? "--" : unhealthyPodsCount.toLocaleString()}
          meta={
            selectedNamespace
              ? `${pods.length.toLocaleString()} pods in ${selectedNamespace}`
              : `${pods.length.toLocaleString()} total pods`
          }
          tone={unhealthyPodsCount > 0 ? "bad" : "neutral"}
        />

        <MetricCard
          label="Warning events"
          value={loading ? "--" : warningEventsCount.toLocaleString()}
          meta={`${events.length.toLocaleString()} total events`}
          tone={warningEventsCount > 0 ? "warn" : "neutral"}
        />
      </section>

      <div className="explorer-toolbar">
        <div
          className="explorer-tabs"
          role="tablist"
          aria-label="Kubernetes resource views"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "pods"}
            className={`explorer-tab ${activeTab === "pods" ? "active" : ""}`}
            onClick={() => setActiveTab("pods")}
          >
            Pods
            <span className="tab-count">{pods.length}</span>
            {unhealthyPodsCount > 0 && (
              <span className="tab-alert">{unhealthyPodsCount}</span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "workloads"}
            className={`explorer-tab ${activeTab === "workloads" ? "active" : ""}`}
            onClick={() => setActiveTab("workloads")}
          >
            Workloads
            <span className="tab-count">{workloads.length}</span>
            {degradedWorkloadsCount > 0 && (
              <span className="tab-alert">{degradedWorkloadsCount}</span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "nodes"}
            className={`explorer-tab ${activeTab === "nodes" ? "active" : ""}`}
            onClick={() => setActiveTab("nodes")}
          >
            Nodes
            <span className="tab-count">{nodes.length}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "resources"}
            className={`explorer-tab ${activeTab === "resources" ? "active" : ""}`}
            onClick={() => setActiveTab("resources")}
          >
            Resources
            <span className="tab-count">{resources?.pods.length ?? 0}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "events"}
            className={`explorer-tab ${activeTab === "events" ? "active" : ""}`}
            onClick={() => setActiveTab("events")}
          >
            Events
            <span className="tab-count">{events.length}</span>
            {warningEventsCount > 0 && (
              <span className="tab-warn">{warningEventsCount}</span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "namespaces"}
            className={`explorer-tab ${activeTab === "namespaces" ? "active" : ""}`}
            onClick={() => setActiveTab("namespaces")}
          >
            Namespaces
            <span className="tab-count">{namespaces.length}</span>
          </button>
        </div>

        <div className="explorer-controls">
          <div className="explorer-search">
            <Search {...iconProps} />
            <input
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder={`Search ${activeTab}`}
              aria-label={`Search ${activeTab}`}
            />
          </div>

          {selectedNodeFilter &&
            (activeTab === "pods" || activeTab === "resources") && (
              <button
                type="button"
                className="filter-pill node-filter-chip"
                onClick={() => setSelectedNodeFilter("")}
                title="Clear node filter"
              >
                <span className="mono">Node: {selectedNodeFilter}</span>
                <X {...actionIconProps} />
              </button>
            )}

          {activeTab === "pods" && (
            <div
              className="filter-pills"
              role="group"
              aria-label="Pod status filter"
            >
              {(
                [
                  ["all", "All"],
                  ["unhealthy", "Unhealthy"],
                  ["running", "Running"],
                  ["pending", "Pending"],
                  ["failed", "Failed"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={`filter-pill ${podFilter === value ? "active" : ""}`}
                  onClick={() => setPodFilter(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {activeTab === "workloads" && (
            <div
              className="filter-pills"
              role="group"
              aria-label="Workload filter"
            >
              {(
                [
                  ["all", "All"],
                  ["degraded", "Degraded"],
                  ["Deployment", "Deployments"],
                  ["StatefulSet", "StatefulSets"],
                  ["ReplicaSet", "ReplicaSets"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={`filter-pill ${workloadFilter === value ? "active" : ""}`}
                  onClick={() => setWorkloadFilter(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {activeTab === "events" && (
            <div
              className="filter-pills"
              role="group"
              aria-label="Event type filter"
            >
              {(
                [
                  ["all", "All"],
                  ["warning", "Warning"],
                  ["normal", "Normal"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={`filter-pill ${eventFilter === value ? "active" : ""}`}
                  onClick={() => setEventFilter(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {loading ? (
        <div className="panel explorer-loading">
          <StateNotice variant="loading">
            Inspecting {selectedContext}
          </StateNotice>
        </div>
      ) : (
        <div className="explorer-body">
          {activeTab === "pods" && (
            <div className={`explorer-split ${selectedPod ? "has-detail" : ""}`}>
              <section className="panel table-panel">
                {filteredPods.length === 0 ? (
                  <div className="table-empty">
                    <p>No pods match the current filter</p>
                  </div>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Pod</th>
                          <th>Phase</th>
                          <th className="num">Ready</th>
                          <th className="num">Restarts</th>
                          <th>Node</th>
                          <th>Issues / Reason</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pagedPods.map((pod) => {
                          const key = `${pod.namespace}/${pod.name}`;
                          const isSelected = selectedPodKey === key;

                          return (
                            <tr
                              key={key}
                              className={`clickable-row ${isSelected ? "selected" : ""}`}
                              onClick={() =>
                                setSelectedPodKey(isSelected ? null : key)
                              }
                            >
                              <td>
                                <strong className="cell-primary">
                                  {pod.name}
                                </strong>
                                <span className="cell-sub mono">
                                  {pod.namespace}
                                </span>
                              </td>
                              <td>
                                <StatusBadge tone={podTone(pod)} dot>
                                  {pod.phase}
                                </StatusBadge>
                              </td>
                              <td className="num mono">
                                {pod.ready_containers}/{pod.total_containers}
                              </td>
                              <td
                                className={`num mono ${pod.restarts > 0 ? "text-warn" : ""}`}
                              >
                                {pod.restarts}
                              </td>
                              <td className="mono cell-muted">
                                {pod.node_name || "--"}
                              </td>
                              <td>
                                {pod.issues && pod.issues.length > 0 ? (
                                  <span className="issue-text mono">
                                    {pod.issues.join(", ")}
                                  </span>
                                ) : pod.reason ? (
                                  <span className="cell-muted mono">
                                    {pod.reason}
                                  </span>
                                ) : (
                                  <span className="cell-muted">--</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {selectedPod && (
                <PodInspectorPanel
                  context={selectedContext}
                  pod={selectedPod}
                  fallbackEvents={selectedPodEvents}
                  onClose={() => setSelectedPodKey(null)}
                  onInvestigatePod={onInvestigatePod}
                />
              )}
            </div>
          )}

          {activeTab === "workloads" && (
            <section className="panel table-panel">
              {filteredWorkloads.length === 0 ? (
                <div className="table-empty">
                  <p>No workloads match the current filter</p>
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Workload</th>
                        <th>Kind</th>
                        <th>Status</th>
                        <th className="num">Ready</th>
                        <th className="num">Avail / Upd</th>
                        <th>Images</th>
                        <th>Issues</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pagedWorkloads.map((workload) => (
                        <tr
                          key={`${workload.kind}-${workload.namespace}-${workload.name}`}
                        >
                          <td>
                            <strong className="cell-primary">
                              {workload.name}
                            </strong>
                            <span className="cell-sub mono">
                              {workload.namespace}
                            </span>
                          </td>
                          <td>
                            <StatusBadge tone="neutral">
                              {workload.kind}
                            </StatusBadge>
                          </td>
                          <td>
                            <StatusBadge
                              tone={workloadTone(workload.status)}
                              dot
                            >
                              {workload.status}
                            </StatusBadge>
                          </td>
                          <td className="num mono">
                            {workload.ready_replicas}/
                            {workload.desired_replicas}
                          </td>
                          <td className="num mono cell-muted">
                            {workload.available_replicas} /{" "}
                            {workload.updated_replicas}
                          </td>
                          <td
                            className="mono cell-muted workload-images-cell"
                            title={workload.images?.join(", ") || ""}
                          >
                            {workload.images && workload.images.length > 0
                              ? workload.images.join(", ")
                              : "--"}
                          </td>
                          <td>
                            {workload.issues && workload.issues.length > 0 ? (
                              <span className="issue-text mono">
                                {workload.issues.join(" · ")}
                              </span>
                            ) : (
                              <span className="cell-muted">--</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {activeTab === "nodes" && (
            <section className="panel table-panel">
              {filteredNodes.length === 0 ? (
                <div className="table-empty">
                  <p>No nodes match the current search</p>
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Node</th>
                        <th>Status</th>
                        <th>Role &amp; Kubelet</th>
                        <th className="num">CPU req / alloc</th>
                        <th className="num">Memory req / alloc</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pagedNodes.map((node) => {
                        const res = nodeResourcesByName.get(node.name);
                        const cpuPct = res
                          ? usagePercent(
                              res.cpu_requests_millis,
                              res.cpu_allocatable_millis,
                            )
                          : null;
                        const memPct = res
                          ? usagePercent(
                              res.memory_requests_bytes,
                              res.memory_allocatable_bytes,
                            )
                          : null;

                        return (
                          <tr key={node.name}>
                            <td>
                              <div className="node-name-cell">
                                <Server {...iconProps} />
                                <div>
                                  <strong className="cell-primary">
                                    {node.name}
                                  </strong>
                                  <span className="cell-sub mono">
                                    {node.internal_ip || "--"} ·{" "}
                                    {node.architecture}
                                  </span>
                                </div>
                              </div>
                            </td>
                            <td>
                              <StatusBadge
                                tone={node.status === "Ready" ? "ok" : "bad"}
                                dot
                              >
                                {node.status}
                              </StatusBadge>
                            </td>
                            <td>
                              <span className="mono">
                                {node.roles.length > 0
                                  ? node.roles.join(", ")
                                  : "worker"}
                              </span>
                              <span className="cell-sub mono">
                                {node.version}
                              </span>
                            </td>
                            <td className="num mono">
                              {res ? (
                                <>
                                  <span>
                                    {formatCpuMillis(res.cpu_requests_millis)} /{" "}
                                    {formatCpuMillis(
                                      res.cpu_allocatable_millis,
                                    )}{" "}
                                    ({cpuPct}%)
                                  </span>
                                  <span className="cell-sub">
                                    {res.cpu_usage_millis !== undefined
                                      ? `${formatCpuMillis(res.cpu_usage_millis)} used · `
                                      : ""}
                                    Cap {formatCpuMillis(res.cpu_capacity_millis)}
                                  </span>
                                </>
                              ) : (
                                <span className="cell-muted">--</span>
                              )}
                            </td>
                            <td className="num mono">
                              {res ? (
                                <>
                                  <span>
                                    {formatMemoryBytes(
                                      res.memory_requests_bytes,
                                    )}{" "}
                                    /{" "}
                                    {formatMemoryBytes(
                                      res.memory_allocatable_bytes,
                                    )}{" "}
                                    ({memPct}%)
                                  </span>
                                  <span className="cell-sub">
                                    {res.memory_usage_bytes !== undefined
                                      ? `${formatMemoryBytes(res.memory_usage_bytes)} used · `
                                      : ""}
                                    Cap{" "}
                                    {formatMemoryBytes(
                                      res.memory_capacity_bytes,
                                    )}
                                  </span>
                                </>
                              ) : (
                                <span className="cell-muted">--</span>
                              )}
                            </td>
                            <td>
                              <button
                                type="button"
                                className="table-action"
                                onClick={() => {
                                  setSelectedNodeFilter(node.name);
                                  setSelectedPodKey(null);
                                  setActiveTab("pods");
                                }}
                              >
                                Inspect pods
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {activeTab === "resources" && (
            <div className="resources-view">
              {resources && (
                <StateNotice
                  variant={resources.metrics_available ? "empty" : "warn"}
                >
                  <div className="resources-status-row">
                    <StatusBadge
                      tone={resources.metrics_available ? "ok" : "neutral"}
                      dot
                    >
                      {resources.metrics_available
                        ? "Metrics server active"
                        : "Allocation telemetry only"}
                    </StatusBadge>
                    <span>
                      {resources.metrics_note ||
                        (resources.metrics_available
                          ? "Showing live CPU and memory usage alongside requested vs allocatable capacity"
                          : "Kubernetes metrics-server unavailable; showing pod requests and limits against allocatable capacity")}
                    </span>
                  </div>
                </StateNotice>
              )}

              {resources && resources.nodes.length > 0 && (
                <div className="node-resources-grid">
                  {resources.nodes.map((node) => {
                    const cpuReqPct = usagePercent(
                      node.cpu_requests_millis,
                      node.cpu_allocatable_millis,
                    );
                    const cpuUsedPct =
                      node.cpu_usage_millis !== undefined
                        ? usagePercent(
                            node.cpu_usage_millis,
                            node.cpu_allocatable_millis,
                          )
                        : null;
                    const memReqPct = usagePercent(
                      node.memory_requests_bytes,
                      node.memory_allocatable_bytes,
                    );
                    const memUsedPct =
                      node.memory_usage_bytes !== undefined
                        ? usagePercent(
                            node.memory_usage_bytes,
                            node.memory_allocatable_bytes,
                          )
                        : null;

                    return (
                      <div key={node.name} className="panel resource-node-card">
                        <div className="resource-node-head">
                          <strong className="mono">{node.name}</strong>
                          <span className="meta mono tabular">
                            Capacity{" "}
                            {formatCpuMillis(node.cpu_capacity_millis)} ·{" "}
                            {formatMemoryBytes(node.memory_capacity_bytes)}
                          </span>
                        </div>

                        {cpuUsedPct !== null && (
                          <div className="resource-bar-group">
                            <div className="resource-bar-label">
                              <span>CPU live usage</span>
                              <span className="mono tabular">
                                {formatCpuMillis(node.cpu_usage_millis)} /{" "}
                                {formatCpuMillis(node.cpu_allocatable_millis)} (
                                {cpuUsedPct}%)
                              </span>
                            </div>
                            <div className="resource-bar-track">
                              <div
                                className={`resource-bar-fill ${usageTone(cpuUsedPct)}`}
                                style={{ width: `${cpuUsedPct}%` }}
                              />
                            </div>
                          </div>
                        )}

                        <div className="resource-bar-group">
                          <div className="resource-bar-label">
                            <span>CPU requested</span>
                            <span className="mono tabular">
                              {formatCpuMillis(node.cpu_requests_millis)} req ·{" "}
                              {formatCpuMillis(node.cpu_limits_millis)} lim /{" "}
                              {formatCpuMillis(node.cpu_allocatable_millis)}{" "}
                              alloc ({cpuReqPct}%)
                            </span>
                          </div>
                          <div className="resource-bar-track">
                            <div
                              className={`resource-bar-fill ${usageTone(cpuReqPct)}`}
                              style={{ width: `${cpuReqPct}%` }}
                            />
                          </div>
                        </div>

                        {memUsedPct !== null && (
                          <div className="resource-bar-group">
                            <div className="resource-bar-label">
                              <span>Memory live usage</span>
                              <span className="mono tabular">
                                {formatMemoryBytes(node.memory_usage_bytes)} /{" "}
                                {formatMemoryBytes(
                                  node.memory_allocatable_bytes,
                                )}{" "}
                                ({memUsedPct}%)
                              </span>
                            </div>
                            <div className="resource-bar-track">
                              <div
                                className={`resource-bar-fill ${usageTone(memUsedPct)}`}
                                style={{ width: `${memUsedPct}%` }}
                              />
                            </div>
                          </div>
                        )}

                        <div className="resource-bar-group">
                          <div className="resource-bar-label">
                            <span>Memory requested</span>
                            <span className="mono tabular">
                              {formatMemoryBytes(node.memory_requests_bytes)}{" "}
                              req ·{" "}
                              {formatMemoryBytes(node.memory_limits_bytes)}{" "}
                              lim /{" "}
                              {formatMemoryBytes(node.memory_allocatable_bytes)}{" "}
                              alloc ({memReqPct}%)
                            </span>
                          </div>
                          <div className="resource-bar-track">
                            <div
                              className={`resource-bar-fill ${usageTone(memReqPct)}`}
                              style={{ width: `${memReqPct}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <section className="panel table-panel">
                {filteredResourcePods.length === 0 ? (
                  <div className="table-empty">
                    <p>No pods match the current filter</p>
                  </div>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Pod</th>
                          <th>Node</th>
                          <th className="num">CPU usage</th>
                          <th className="num">CPU req / limit</th>
                          <th className="num">Memory usage</th>
                          <th className="num">Memory req / limit</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pagedResourcePods.map((pod) => {
                          const key = `${pod.namespace}/${pod.name}`;
                          const linkedPod = podLookup.get(key);
                          return (
                            <tr
                              key={key}
                              className={linkedPod ? "clickable-row" : undefined}
                              onClick={() => {
                                if (!linkedPod) return;
                                setSelectedPodKey(key);
                                setActiveTab("pods");
                              }}
                            >
                              <td>
                                <strong className="cell-primary">
                                  {pod.name}
                                </strong>
                                <span className="cell-sub mono">
                                  {pod.namespace}
                                </span>
                              </td>
                              <td className="mono cell-muted">
                                {pod.node_name || "--"}
                              </td>
                              <td className="num mono">
                                {formatCpuMillis(pod.cpu_usage_millis)}
                              </td>
                              <td className="num mono cell-muted">
                                {formatCpuMillis(pod.cpu_requests_millis)} /{" "}
                                {formatCpuMillis(pod.cpu_limits_millis)}
                              </td>
                              <td className="num mono">
                                {formatMemoryBytes(pod.memory_usage_bytes)}
                              </td>
                              <td className="num mono cell-muted">
                                {formatMemoryBytes(pod.memory_requests_bytes)} /{" "}
                                {formatMemoryBytes(pod.memory_limits_bytes)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          )}

          {activeTab === "events" && (
            <section className="panel table-panel">
              {filteredEvents.length === 0 ? (
                <div className="table-empty">
                  <p>No Kubernetes events match the current filter</p>
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Type</th>
                        <th>Reason</th>
                        <th>Object</th>
                        <th>Message</th>
                        <th className="num">Count</th>
                        <th className="num">Last seen</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pagedEvents.map((event, index) => {
                        const podKey =
                          event.object_kind === "Pod"
                            ? `${event.namespace}/${event.object_name}`
                            : "";
                        const linkedPod = podKey
                          ? podLookup.get(podKey)
                          : undefined;

                        return (
                          <tr
                            key={`${event.namespace}-${event.object_name}-${event.reason}-${event.last_seen ?? index}`}
                          >
                            <td>
                              <StatusBadge
                                tone={
                                  event.type.toLowerCase() === "warning"
                                    ? "warn"
                                    : "neutral"
                                }
                                dot
                              >
                                {event.type}
                              </StatusBadge>
                            </td>
                            <td className="mono cell-primary">
                              {event.reason}
                            </td>
                            <td>
                              <strong className="cell-primary mono">
                                {event.object_kind}/{event.object_name}
                              </strong>
                              <span className="cell-sub mono">
                                {event.namespace}
                              </span>
                            </td>
                            <td className="event-message-cell">
                              {event.message}
                            </td>
                            <td className="num mono">{event.count || 1}</td>
                            <td
                              className="num mono cell-muted"
                              title={
                                event.first_seen
                                  ? `First seen ${formatTimestamp(event.first_seen)}`
                                  : event.last_seen || ""
                              }
                            >
                              {formatTimestamp(event.last_seen)}
                            </td>
                            <td>
                              {linkedPod ? (
                                <button
                                  type="button"
                                  className="table-action"
                                  onClick={() => {
                                    setSelectedPodKey(podKey);
                                    setActiveTab("pods");
                                  }}
                                >
                                  Inspect pod
                                </button>
                              ) : (
                                <span className="cell-muted">--</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {activeTab === "namespaces" && (
            <section className="panel table-panel">
              {filteredNamespaces.length === 0 ? (
                <div className="table-empty">
                  <p>No namespaces match the current search</p>
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Namespace</th>
                        <th>Status</th>
                        <th className="num">Pods (unhealthy)</th>
                        <th className="num">Workloads</th>
                        <th className="num">Warnings</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pagedNamespaces.map((ns) => {
                        const stats = namespaceStats.get(ns.name);
                        const isActiveFilter = selectedNamespace === ns.name;

                        return (
                          <tr key={ns.name}>
                            <td>
                              <strong className="cell-primary mono">
                                {ns.name}
                              </strong>
                            </td>
                            <td>
                              <StatusBadge
                                tone={ns.status === "Active" ? "ok" : "warn"}
                                dot
                              >
                                {ns.status}
                              </StatusBadge>
                            </td>
                            <td className="num mono">
                              {selectedNamespace === ""
                                ? stats
                                  ? `${stats.pods}${stats.unhealthyPods > 0 ? ` (${stats.unhealthyPods})` : ""}`
                                  : "0"
                                : "--"}
                            </td>
                            <td className="num mono">
                              {selectedNamespace === ""
                                ? (stats?.workloads ?? 0)
                                : "--"}
                            </td>
                            <td
                              className={`num mono ${stats && stats.warnings > 0 ? "text-warn" : ""}`}
                            >
                              {selectedNamespace === ""
                                ? (stats?.warnings ?? 0)
                                : "--"}
                            </td>
                            <td>
                              <button
                                type="button"
                                className="table-action"
                                onClick={() => {
                                  setSelectedNamespace(
                                    isActiveFilter ? "" : ns.name,
                                  );
                                  setSelectedPodKey(null);
                                  setActiveTab("pods");
                                }}
                              >
                                {isActiveFilter ? "Show all" : "Inspect pods"}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {activeItemsCount > 0 && (
            <div className="explorer-pagination">
              <span className="meta tabular">
                Showing {pageStart + 1}–{Math.min(pageEnd, activeItemsCount)} of{" "}
                {activeItemsCount}
              </span>

              <div className="pagination-controls">
                <label className="pagination-size">
                  <span>Rows</span>
                  <select
                    value={pageSize}
                    onChange={(event) =>
                      setPageSize(Number(event.target.value))
                    }
                    aria-label="Rows per page"
                  >
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                  </select>
                </label>

                <button
                  type="button"
                  className="table-action"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={safePage <= 1}
                >
                  Previous
                </button>
                <span className="meta tabular">
                  Page {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  className="table-action"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={safePage >= totalPages}
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
