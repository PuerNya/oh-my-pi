import { getCodexCompatibleTurnIdentity } from "@oh-my-pi/pi-ai/providers/codex-compatible-state";
import { type AgentSessionHandle, isLocalAgentSession } from "../session/agent-session-handle";
import type { ToolSession } from "../tools";

export function codexSpawnParent(parent: AgentSessionHandle | undefined) {
	if (!parent || !isLocalAgentSession(parent)) return undefined;
	const parentThreadId = parent.sessionId;
	if (!parentThreadId) return undefined;
	const turn =
		parent.model?.api === "codex-compatible-responses"
			? getCodexCompatibleTurnIdentity(parent.providerSessionState, parentThreadId)
			: undefined;
	return { parentThreadId, parentTurnId: turn?.turnId, rootTurnId: turn?.rootTurnId };
}

/**
 * The main session whose subagent tree a spawn from `session` joins (`ExecutorOptions.rootSessionId`): the root the
 * session holds (a subagent's, a revived agent's, an advisor's or a `/tan` clone's), else a main session's own id. A
 * subagent session that holds none passes none on.
 */
export function spawnRootSessionId(
	session: Pick<ToolSession, "taskDepth" | "getSessionId" | "getRootSessionId">,
): string | undefined {
	const root = session.getRootSessionId?.();
	if (root !== undefined || (session.taskDepth ?? 0) > 0) return root;
	return session.getSessionId?.() ?? undefined;
}
