import type {
	Icon,
	McpServer,
	RegisteredTool,
	StandardSchemaWithJSON,
	ToolAnnotations,
	ToolCallback,
} from "@modelcontextprotocol/server";

/**
 * The only `McpServer` surface the tool modules use. Keeping it narrow makes
 * it explicit that per-call visibility is decided at registration, before any
 * handler or schema is exposed. It mirrors the current SDK `registerTool`
 * schema-object overload; raw Zod-shape registration is not used here.
 */
export type ToolRegistrar = {
	registerTool<
		OutputArgs extends StandardSchemaWithJSON,
		InputArgs extends StandardSchemaWithJSON | undefined = undefined,
	>(
		name: string,
		config: {
			title?: string;
			description?: string;
			inputSchema?: InputArgs;
			outputSchema?: OutputArgs;
			annotations?: ToolAnnotations;
			icons?: Icon[];
			_meta?: Record<string, unknown>;
		},
		callback: ToolCallback<InputArgs>,
	): RegisteredTool;
};

/**
 * Registers tools on a per-credential server and hides the ones this principal
 * cannot execute. `disable()` keeps the handler registered but removes the tool
 * from `tools/list` and rejects a direct `tools/call` before it can run; the
 * handler's own scope and confirmation checks remain the execution authority.
 */
export function createVisibleToolRegistrar(
	server: McpServer,
	visible: ReadonlySet<string>,
): ToolRegistrar {
	return {
		registerTool(name, config, callback) {
			const tool = server.registerTool(name, config, callback);
			if (!visible.has(name)) tool.disable();
			return tool;
		},
	};
}
