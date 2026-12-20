import { PERMISSIONS, type ScriptParam } from "@redroid/shared";

import { JOB_AUDIT_ACTIONS, type JobAuditSink } from "./job-audit.js";
import type { ScriptRegistry } from "./scripts.js";
import type { AutomationStore } from "./store.js";
import type { JobAuditContext } from "./types.js";

export const PUBLISHED_SCRIPT_TOOL_PREFIX = "script_";

export type McpPublishedScriptTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export interface McpScriptCatalog {
  listPublished(): Promise<McpPublishedScriptTool[]>;
  run(
    name: string,
    args: Record<string, unknown>,
    instanceId: string,
  ): Promise<{ jobId: string }>;
}

export const publishedScriptToolName = (scriptId: string): string =>
  `${PUBLISHED_SCRIPT_TOOL_PREFIX}${scriptId}`;

export const parsePublishedScriptToolName = (name: string): string | null => {
  if (!name.startsWith(PUBLISHED_SCRIPT_TOOL_PREFIX)) return null;
  const scriptId = name.slice(PUBLISHED_SCRIPT_TOOL_PREFIX.length).trim();
  return scriptId.length > 0 ? scriptId : null;
};

const paramProperty = (param: ScriptParam): Record<string, unknown> => {
  const description = param.description;
  const withMeta = (
    schema: Record<string, unknown>,
  ): Record<string, unknown> => ({
    ...schema,
    ...(description ? { description } : {}),
    ...(param.default !== undefined ? { default: param.default } : {}),
  });
  switch (param.type) {
    case "int":
      return withMeta({ type: "integer" });
    case "enum":
      return withMeta({ type: "string", enum: param.values });
    default:
      return withMeta({ type: "string" });
  }
};

export const scriptParamsToInputSchema = (
  params: readonly ScriptParam[],
): Record<string, unknown> => {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const param of params) {
    properties[param.name] = paramProperty(param);
    if (param.required !== false && param.default === undefined)
      required.push(param.name);
  }
  return {
    type: "object",
    properties,
    required,
    additionalProperties: false,
  };
};

export const canSeePublishedScriptTools = (
  scopes: readonly string[],
): boolean => scopes.includes(PERMISSIONS.AUTOMATION_JOB_RUN);

export const createMcpScriptCatalog = (input: {
  scripts: ScriptRegistry;
  jobs: Pick<AutomationStore, "enqueue">;
  actorUserId: string;
  ownerUserId: string;
  audit: JobAuditContext;
  jobAudit?: JobAuditSink;
}): McpScriptCatalog => ({
  async listPublished() {
    const summaries = await input.scripts.list();
    const tools: McpPublishedScriptTool[] = [];
    for (const summary of summaries) {
      if (summary.publishedVersion === null) continue;
      const published = await input.scripts.publishedVersion(summary.id);
      tools.push({
        name: publishedScriptToolName(summary.id),
        description:
          published.definition.description?.trim() || published.definition.name,
        inputSchema: scriptParamsToInputSchema(published.definition.params),
      });
    }
    return tools;
  },
  async run(name, args, instanceId) {
    const scriptId = parsePublishedScriptToolName(name);
    if (!scriptId) throw new Error(`未知脚本工具 ${name}`);
    const published = await input.scripts.publishedVersion(scriptId);
    const schema = scriptParamsToInputSchema(published.definition.params);
    const required = Array.isArray(schema.required)
      ? schema.required.filter(
          (item): item is string => typeof item === "string",
        )
      : [];
    for (const param of required) {
      if (args[param] === undefined || args[param] === "")
        throw new Error(`缺少参数 ${param}`);
    }
    const job = await input.jobs.enqueue({
      actorUserId: input.actorUserId,
      ownerUserId: input.ownerUserId,
      action: {
        type: "script.run",
        scriptId,
        version: published.version,
        definition: published.definition,
      },
      targets: [{ instanceId, hostId: "local" }],
      audit: input.audit,
    });
    await input.jobAudit?.record({
      actorType: input.audit.actorType,
      actorId: input.actorUserId,
      actorLabel: input.audit.actorLabel,
      action: JOB_AUDIT_ACTIONS.created,
      targetType: "automation_job",
      targetId: job.id,
      result: "succeeded",
      correlationId: input.audit.correlationId,
      metadata: {
        ownerUserId: input.ownerUserId,
        trigger: input.audit.trigger,
        scriptId,
        instanceIds: [instanceId],
      },
    });
    return { jobId: job.id };
  },
});
