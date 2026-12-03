import { randomUUID } from "node:crypto";
import {
	type Server as McpProtocolServer,
	WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";

export const MAX_OPEN_MCP_SESSIONS = 32;
const MCP_SESSION_ID_HEADER = "mcp-session-id";

type McpRequestOptions = Parameters<WebStandardStreamableHTTPServerTransport["handleRequest"]>[1];

interface McpSession {
	readonly server: McpProtocolServer;
	readonly transport: WebStandardStreamableHTTPServerTransport;
}

async function closeMcpSession(session: McpSession): Promise<void> {
	await Promise.allSettled([session.transport.close(), session.server.close()]);
}

function sessionNotFoundResponse(): Response {
	return Response.json(
		{ jsonrpc: "2.0", error: { code: -32001, message: "Session not found" }, id: null },
		{ status: 404 },
	);
}

export class CursorPiToolBridgeMcpSessions {
	private readonly createServer: () => McpProtocolServer;
	private readonly sessions = new Map<string, McpSession>();

	constructor(createServer: () => McpProtocolServer) {
		this.createServer = createServer;
	}

	async handleRequest(request: Request, options: McpRequestOptions): Promise<Response> {
		const sessionId = request.headers.get(MCP_SESSION_ID_HEADER);
		const session = sessionId === null ? await this.openSession() : this.touchSession(sessionId);
		if (!session) return sessionNotFoundResponse();
		return session.transport.handleRequest(request, options);
	}

	notifyToolListChanged(): void {
		for (const { server } of this.sessions.values()) {
			void server.sendToolListChanged().catch(() => {});
		}
	}

	async close(): Promise<void> {
		const sessions = [...this.sessions.values()];
		this.sessions.clear();
		await Promise.all(sessions.map(closeMcpSession));
	}

	private touchSession(sessionId: string): McpSession | undefined {
		const session = this.sessions.get(sessionId);
		if (!session) return undefined;
		this.sessions.delete(sessionId);
		this.sessions.set(sessionId, session);
		return session;
	}

	private async openSession(): Promise<McpSession> {
		const transport = new WebStandardStreamableHTTPServerTransport({
			sessionIdGenerator: randomUUID,
			onsessioninitialized: (sessionId) => this.registerSession(sessionId, session),
			onsessionclosed: (sessionId) => {
				this.sessions.delete(sessionId);
			},
		});
		const session: McpSession = { server: this.createServer(), transport };
		await session.server.connect(transport);
		return session;
	}

	private registerSession(sessionId: string, session: McpSession): void {
		this.sessions.set(sessionId, session);
		for (const [evictedId, evicted] of this.sessions) {
			if (this.sessions.size <= MAX_OPEN_MCP_SESSIONS) return;
			this.sessions.delete(evictedId);
			void closeMcpSession(evicted);
		}
	}
}
