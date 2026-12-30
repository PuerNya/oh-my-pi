import { browserMessages } from "@oh-my-pi/pi-utils/locale";
import copy from "./collab.messages.json" with { type: "json" };

export const webText = browserMessages(copy);

export function statusText(status: string): string {
	switch (status) {
		case "running":
			return webText("collab.state.running");
		case "pending":
			return webText("collab.state.pending");
		case "completed":
			return webText("collab.state.completed");
		case "cancelled":
			return webText("collab.state.cancelled");
		case "aborted":
			return webText("collab.state.aborted");
		case "failed":
			return webText("collab.state.failed");
		case "done":
			return webText("collab.state.done");
		case "merge failed":
			return webText("collab.state.mergeFailed");
		case "idle":
			return webText("collab.state.idle");
		case "active":
			return webText("collab.state.active");
		case "stopped":
			return webText("collab.state.stopped");
		case "error":
			return webText("collab.state.error");
		case "exited":
			return webText("collab.state.exited");
		case "paused":
			return webText("collab.state.paused");
		case "budget-limited":
			return webText("collab.state.budgetLimited");
		case "queued":
			return webText("collab.state.queued");
		case "waiting":
			return webText("collab.state.waiting");
		case "success":
			return webText("collab.state.success");
		case "delivered":
			return webText("collab.state.delivered");
		case "host":
			return webText("collab.state.host");
		case "guest":
			return webText("collab.state.guest");
		case "warning":
			return webText("collab.state.warning");
		case "info":
			return webText("collab.state.info");
		case "offline":
			return webText("collab.state.offline");
		case "online":
			return webText("collab.state.online");
		case "busy":
			return webText("collab.state.busy");
		case "closed":
			return webText("collab.state.closed");
		case "working":
			return webText("collab.state.working");
		case "ready":
			return webText("collab.state.ready");
		default:
			return status;
	}
}
