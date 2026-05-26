import { emitEvent, updateProjectStatus } from "@/lib/events";

export async function testDeployment(
  projectId: string,
  deploymentId: string,
  deployUrl: string
): Promise<void> {
  await emitEvent(projectId, "test.started", { url: deployUrl }, deploymentId);

  try {
    // 1. Fetch main page
    let html: string;
    let status: number;
    try {
      const res = await fetch(deployUrl, { signal: AbortSignal.timeout(10_000) });
      status = res.status;
      html = await res.text();
    } catch (err) {
      await emitEvent(projectId, "test.failed", { reason: `Could not reach app: ${err}`, url: deployUrl }, deploymentId);
      await updateProjectStatus(projectId, "degraded");
      return;
    }

    if (status >= 400) {
      await emitEvent(projectId, "test.failed", { reason: `HTTP ${status}`, url: deployUrl }, deploymentId);
      await updateProjectStatus(projectId, "degraded");
      return;
    }

    if (html.length < 100) {
      await emitEvent(projectId, "test.failed", {
        reason: "Response body too small — app may not be building correctly",
        byteLength: html.length,
      }, deploymentId);
      await updateProjectStatus(projectId, "degraded");
      return;
    }

    // 2. Check that JS/CSS assets referenced in the HTML actually load
    //    This catches React/Vite apps where the HTML shell serves but the bundle 404s
    const failures: string[] = [];
    const assetRe = /<(?:script|link)[^>]+(?:src|href)="([^"?#"]+)"/g;
    let m: RegExpExecArray | null;
    let checked = 0;

    while ((m = assetRe.exec(html)) !== null && checked < 6) {
      const href = m[1];
      // Only check relative asset paths (JS/CSS bundles, not external CDN links)
      if (href.startsWith("/") && href !== "/" && (href.includes(".js") || href.includes(".css"))) {
        const assetUrl = new URL(href, deployUrl).toString();
        try {
          const ar = await fetch(assetUrl, { signal: AbortSignal.timeout(5_000) });
          if (!ar.ok) failures.push(`${href} → ${ar.status}`);
        } catch {
          failures.push(`${href} → unreachable`);
        }
        checked++;
      }
    }

    if (failures.length > 0) {
      await emitEvent(projectId, "test.failed", {
        reason: "Static asset(s) missing — the app likely did not build correctly (no 'npm run build' or 'dist/' folder not served)",
        failures,
      }, deploymentId);
      await updateProjectStatus(projectId, "degraded");
      return;
    }

    await emitEvent(projectId, "test.passed", {
      url: deployUrl,
      htmlBytes: html.length,
      assetsChecked: checked,
    }, deploymentId);

  } catch (err) {
    await emitEvent(projectId, "test.failed", { reason: String(err) }, deploymentId);
    await updateProjectStatus(projectId, "degraded");
  }
}
