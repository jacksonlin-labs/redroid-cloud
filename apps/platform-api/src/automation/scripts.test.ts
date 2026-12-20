import { describe, expect, it } from "vitest";

import { PERMISSIONS } from "@redroid/shared";

import { PlatformError } from "../auth/errors.js";
import { MemoryConfigAuditSink } from "./config-audit.js";
import { MemoryAutomationScriptStore, ScriptRegistry } from "./scripts.js";

const actorUserId = "00000000-0000-4000-8000-0000000000a1";
const ownerUserId = "00000000-0000-4000-8000-0000000000a2";

const delayDefinition = {
  name: "wait-a-bit",
  params: [],
  steps: [{ id: "s1", type: "wait.delay", ms: 50 }],
};

const shellDefinition = {
  name: "pm-path",
  params: [{ name: "pkg", type: "packageName" as const }],
  steps: [
    {
      id: "shell-1",
      type: "shell.oneshot",
      template: "pm path {{pkg}}",
      args: { pkg: "com.android.settings" },
    },
  ],
};

const permissions = [
  PERMISSIONS.AUTOMATION_SCRIPT_CREATE,
  PERMISSIONS.AUTOMATION_SCRIPT_UPDATE,
  PERMISSIONS.AUTOMATION_SCRIPT_PUBLISH,
];

const registry = () => new ScriptRegistry(new MemoryAutomationScriptStore());

describe("T12 script registry", () => {
  it("creates a draft, keeps new versions unpublished, and publishes a specified version", async () => {
    const scripts = registry();
    const created = await scripts.create({
      actorUserId,
      ownerUserId,
      actorPermissions: permissions,
      definition: delayDefinition,
    });
    expect(created.status).toBe("draft");
    expect(created.versions).toHaveLength(1);
    expect(created.versions[0]?.status).toBe("draft");
    expect(created.versions[0]?.publishedAt).toBeNull();

    const withVersion = await scripts.addVersion({
      scriptId: created.id,
      actorUserId,
      actorPermissions: permissions,
      definition: {
        ...delayDefinition,
        steps: [{ id: "s1", type: "wait.delay", ms: 100 }],
      },
    });
    expect(withVersion.status).toBe("draft");
    expect(withVersion.versions).toHaveLength(2);
    expect(
      withVersion.versions.every((version) => version.status === "draft"),
    ).toBe(true);

    const published = await scripts.publish({
      scriptId: created.id,
      version: 2,
      actorUserId,
      actorPermissions: permissions,
    });
    expect(published.status).toBe("published");
    expect(published.versions[0]?.status).toBe("draft");
    expect(published.versions[1]?.status).toBe("published");
    expect(published.versions[1]?.publishedAt).toEqual(expect.any(String));
  });

  it("refuses a shell.oneshot script without automation:action:shell", async () => {
    const scripts = registry();
    await expect(
      scripts.create({
        actorUserId,
        ownerUserId,
        actorPermissions: permissions,
        definition: shellDefinition,
      }),
    ).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    } satisfies Partial<PlatformError>);

    const created = await scripts.create({
      actorUserId,
      ownerUserId,
      actorPermissions: [...permissions, PERMISSIONS.AUTOMATION_ACTION_SHELL],
      definition: shellDefinition,
    });
    expect(created.versions[0]?.definition.steps[0]?.type).toBe(
      "shell.oneshot",
    );
  });

  it("audits create, new version, publish and delete as the acting user", async () => {
    const audit = new MemoryConfigAuditSink();
    const scripts = new ScriptRegistry(
      new MemoryAutomationScriptStore(),
      audit,
    );
    const context = { actorLabel: "operator", correlationId: "cor_t36" };
    const created = await scripts.create({
      actorUserId,
      ownerUserId,
      actorPermissions: permissions,
      definition: delayDefinition,
      audit: context,
    });
    await scripts.addVersion({
      scriptId: created.id,
      actorUserId,
      actorPermissions: permissions,
      definition: delayDefinition,
      audit: context,
    });
    await scripts.publish({
      scriptId: created.id,
      version: 2,
      actorUserId,
      actorPermissions: permissions,
      audit: context,
    });
    await expect(
      scripts.delete({
        scriptId: created.id,
        actorUserId,
        actorPermissions: permissions,
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await scripts.delete({
      scriptId: created.id,
      actorUserId,
      actorPermissions: [...permissions, PERMISSIONS.AUTOMATION_SCRIPT_DELETE],
      audit: context,
    });
    expect(audit.events.map((event) => event.action)).toEqual([
      "automation.script.created",
      "automation.script.version_created",
      "automation.script.published",
      "automation.script.deleted",
    ]);
    expect(
      audit.events.every(
        (event) =>
          event.actorId === actorUserId &&
          event.actorLabel === "operator" &&
          event.correlationId === "cor_t36" &&
          event.targetType === "automation_script" &&
          event.targetId === created.id,
      ),
    ).toBe(true);
    expect(audit.events[2]?.metadata).toEqual({ version: 2 });
    // Gone from lists and runs; a second delete is a 404, not a second audit.
    expect(await scripts.list()).toEqual([]);
    await expect(scripts.publishedVersion(created.id)).rejects.toThrow();
    await expect(
      scripts.delete({
        scriptId: created.id,
        actorUserId,
        actorPermissions: [
          ...permissions,
          PERMISSIONS.AUTOMATION_SCRIPT_DELETE,
        ],
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(audit.events).toHaveLength(4);
  });
});
