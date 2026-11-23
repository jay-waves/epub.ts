import { useEffect, useRef, useState } from "react";
import { getBrowserDefaultLanguage } from "../../../platform/ai-prompt";
import { browserAiCapabilities, DEFAULT_AI_PROMPT } from "../../../platform/browser-ai";
import { SettingsToggle } from "./settings-toggle";

export function TranslationSettings({ enabled, llmEnabled, onEnabledChange }: {
  enabled: boolean;
  llmEnabled: boolean;
  onEnabledChange(enabled: boolean): void;
}) {
  const [prompt, setPrompt] = useState(() => browserAiCapabilities.getAiConfig().prompt);
  const [error, setError] = useState("");
  const draft = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const save = (closing = false) => {
    clearTimeout(timer.current);
    if (draft.current === null) return;
    const value = draft.current.trim() ? draft.current : DEFAULT_AI_PROMPT;
    try {
      browserAiCapabilities.setAiConfig({ prompt: value });
      draft.current = null;
      if (!closing) {
        setPrompt(value);
        setError("");
      }
    } catch (failure) {
      if (!closing) setError(failure instanceof Error ? failure.message : "Could not save translation prompt.");
    }
  };
  useEffect(() => () => save(true), []);

  const edit = (value: string) => {
    draft.current = value;
    setPrompt(value);
    setError("");
    clearTimeout(timer.current);
    timer.current = setTimeout(save, 500);
  };

  return <section className="settings-group settings-translate" aria-label="Translate settings" onBlur={() => save()}>
    <div className="settings-section-heading"><div><h2>Translate</h2><p>{llmEnabled
      ? 'Uses the model and API key configured in LLM. The prompt controls the translation language.'
      : 'LLM is off. Translate opens Google Translate in a new tab.'}</p></div>
      <SettingsToggle label="Enable Translate" checked={enabled} onCheckedChange={onEnabledChange} />
    </div>
    <fieldset className="settings-fieldset" disabled={!enabled || !llmEnabled}>
      <label className="settings-field"><span>Translation Prompt</span><textarea rows={7} value={prompt} onChange={(event) => edit(event.target.value)} /></label>
      <p className="settings-hint">{'{{browserDefault}}'} uses your browser language ({getBrowserDefaultLanguage()}). Replace it with a language of your choice. {'{{selectedText}}'} inserts the selected text. Clear the prompt to restore the default.</p>
    </fieldset>
    {error && <p role="alert" className="settings-error">{error}</p>}
  </section>;
}
