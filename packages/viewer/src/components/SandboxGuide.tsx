import { useI18n } from "../i18n/context.js";
import { currentGuideStep, type GuideProgress } from "../model/sandboxGuide.js";

interface Props {
  progress: GuideProgress;
  /** "Show me the code": the app opens the code panel (the code drawer on a phone). */
  onShowCode(): void;
  onCollapse(): void;
}

/**
 * The three-step beginner guide of the free-build workspace (Phase 2.5). A warm, clearly visible card above the views (Phase 2.6):
 * no overlay, nothing to dismiss first, and it never writes to browser storage. Each step ticks itself
 * when the app sees the real action happen.
 */
export function SandboxGuide({ progress, onShowCode, onCollapse }: Props) {
  const { t } = useI18n();
  const step = currentGuideStep(progress);
  const done = [progress.moved, progress.added, progress.code];
  const long = step === 1 ? t.guideStep1 : step === 2 ? t.guideStep2 : step === 3 ? t.guideStep3 : t.guideDone;
  const short = step === 1 ? t.guideStep1Short : step === 2 ? t.guideStep2Short : step === 3 ? t.guideStep3Short : t.guideDoneShort;
  // "✦ Guide 1/3": the word may be dropped where the strip is very tight, the count never.
  const chip = t.guideProgress(step === "done" ? 3 : step, 3);
  const cut = chip.lastIndexOf(" ") + 1;
  const chipLabel = chip.slice(0, cut), chipCount = chip.slice(cut);
  return (
    <section className="guide" aria-label={t.guideAria} data-testid="sandbox-guide" data-step={step} data-done={step === "done" ? "true" : "false"}>
      <span className="guide-chip" data-testid="sandbox-guide-progress"><span className="guide-dot" aria-hidden="true" /><span className="guide-chip-label">{chipLabel}</span>{chipCount}</span>
      <ol className="guide-pips" aria-hidden="true">
        {done.map((d, i) => (
          <li key={i} data-testid={`sandbox-guide-step-${i + 1}`} data-done={d ? "true" : "false"} data-current={step === i + 1 ? "true" : "false"}>{d ? "✓" : i + 1}</li>
        ))}
      </ol>
      <p className="guide-text" role="status">
        <span className="guide-long">{long}</span>
        <span className="guide-short">{short}</span>
      </p>
      {step === 3 && (
        <button type="button" className="guide-action" onClick={onShowCode} data-testid="sandbox-guide-show-code">{t.guideShowCode}</button>
      )}
      <button type="button" className="guide-close" onClick={onCollapse} aria-label={t.guideCollapse} title={t.guideCollapse} data-testid="sandbox-guide-collapse">×</button>
    </section>
  );
}
