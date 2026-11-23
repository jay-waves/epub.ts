import { useEffect, useRef, useState } from "react";
import type { AiConfig } from "../../../platform/types";
import { browserAiCapabilities } from "../../../platform/browser-ai";
import { SettingsToggle } from "./settings-toggle";

export function LlmSettings({ enabled, onEnabledChange }: {
  enabled: boolean;
  onEnabledChange(enabled: boolean): void;
}) {
  const [config, setConfig] = useState(() => browserAiCapabilities.getAiConfig());
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  const draft = useRef({ config, apiKey: '', dirty: false });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const testRequest = useRef<AbortController | null>(null);

  const applySaved = () => {
    const saved = browserAiCapabilities.getAiConfig();
    draft.current = { config: saved, apiKey: '', dirty: false };
    setConfig(saved);
    setApiKey('');
    return saved;
  };

  const save = (closing = false) => {
    clearTimeout(timer.current);
    const { config, apiKey, dirty } = draft.current;
    if (!dirty) return true;
    try {
      browserAiCapabilities.setAiConfig({
        model: config.model,
        baseUrl: config.baseUrl,
        rememberApiKey: config.rememberApiKey,
        ...(apiKey.trim() ? { apiKey } : {}),
      });
      draft.current.dirty = false;
      if (!closing) {
        const saved = applySaved();
        setError('');
        setStatus(saved.rememberApiKey ? 'Saved in this browser.' : 'Settings saved. API key stays in memory until this page reloads or closes.');
      }
      return true;
    } catch (failure) {
      if (!closing) {
        setStatus('');
        setError(failure instanceof Error ? failure.message : 'Could not save LLM settings.');
      }
      return false;
    }
  };

  useEffect(() => () => {
    testRequest.current?.abort();
    save(true);
  }, []);

  const edit = (updated: AiConfig, delayed = true) => {
    draft.current.config = updated;
    draft.current.dirty = true;
    setConfig(updated);
    setError('');
    clearTimeout(timer.current);
    if (delayed) {
      setStatus('Saving…');
      timer.current = setTimeout(save, 500);
    } else save();
  };

  const editBaseUrl = (baseUrl: string) => {
    // A pending key belongs to the previous destination.
    draft.current.apiKey = '';
    setApiKey('');
    edit({ ...draft.current.config, baseUrl, apiKeyConfigured: false });
  };

  const runAction = async (action: 'test' | 'reset' | 'clear') => {
    if (testRequest.current) return;
    if (action === 'test' && !save()) return;
    setError('');
    setStatus('');
    try {
      if (action !== 'test') {
        clearTimeout(timer.current);
        draft.current.apiKey = '';
        draft.current.dirty = false;
        browserAiCapabilities.setAiConfig(action === 'reset'
          ? { reset: true }
          : { apiKey: '', rememberApiKey: false });
      }
      if (action === 'test') {
        const controller = new AbortController();
        testRequest.current = controller;
        setBusy(true);
        setStatus('Testing…');
        await browserAiCapabilities.requestAi({ text: 'hello' }, controller.signal);
        if (controller.signal.aborted) return;
        setStatus('LLM connection successful.');
      }
      applySaved();
    } catch (failure) {
      if (testRequest.current?.signal.aborted) return;
      if (action !== 'test') applySaved();
      setStatus('');
      setError(failure instanceof Error ? failure.message : 'LLM action failed.');
    } finally {
      if (!testRequest.current?.signal.aborted) setBusy(false);
      testRequest.current = null;
    }
  };

  return <form className="settings-group settings-llm" data-enabled={enabled} onBlur={() => save()} onSubmit={(event) => { event.preventDefault(); save(); }}>
    <div className="settings-section-heading"><div><h2>LLM</h2><p>Connect directly to an OpenAI-compatible model. The provider must allow browser requests (CORS).</p></div>
      <SettingsToggle label="Enable LLM" checked={enabled} onCheckedChange={onEnabledChange} />
    </div>
    <fieldset disabled={!enabled || busy} className="settings-fieldset">
      <label className="settings-field"><span>Model name</span>
        <input value={config.model} placeholder="Provider model name" spellCheck={false} onChange={(event) => edit({ ...draft.current.config, model: event.target.value })} />
      </label>
      <label className="settings-field"><span>Base URL</span>
        <input type="url" value={config.baseUrl} placeholder="https://…/v1" spellCheck={false} onChange={(event) => editBaseUrl(event.target.value)} />
      </label>
      <p className="settings-hint">HTTPS, or HTTP for localhost / 127.0.0.1 / [::1]. Changing the Base URL clears the current key; enter it again for the new endpoint. Redirects are blocked.</p>
      <label className="settings-field"><span>API key</span>
        <input type="password" autoComplete="off" spellCheck={false} autoCapitalize="none" value={apiKey}
          placeholder={config.apiKeyConfigured ? '*****' : 'API key'}
          onChange={(event) => {
            const value = event.target.value;
            clearTimeout(timer.current);
            draft.current.apiKey = value;
            draft.current.dirty = true;
            setApiKey(value); setError(''); setStatus('');
          }} />
      </label>
      <div className="settings-storage-choice">
        <div className="settings-toggle-row">
          <span className="settings-field-title">Remember API key in this browser</span>
          <SettingsToggle label="Remember API key in this browser" checked={config.rememberApiKey} describedBy="llm-key-storage-risk"
            onCheckedChange={(rememberApiKey) => edit({ ...draft.current.config, rememberApiKey }, false)} />
        </div>
        <p id="llm-key-storage-risk" className="settings-hint">
          {config.rememberApiKey
            ? 'Warning: your API key will be stored unencrypted in this browser. Injected scripts (XSS) or someone with access to your browser profile may steal it. Use a separate, revocable key with a hard spending limit; never use a production or high-limit key.'
            : 'Default: the key stays only in memory and is cleared when this page reloads or closes. This does not protect against injected scripts (XSS). Use a separate key with a hard spending limit.'}
        </p>
      </div>
      <div className="settings-actions">
        <button className="settings-test" type="button" onClick={() => void runAction('test')}>Test</button>
        <button className="settings-test" type="button" onClick={() => void runAction('reset')}>Reset</button>
        <button className="settings-test" type="button" disabled={!config.apiKeyConfigured && !apiKey.trim()} onClick={() => void runAction('clear')}>Clear key</button>
        <span className="settings-token-usage"><strong>{config.totalTokens.toLocaleString()}</strong><span>tokens</span></span>
      </div>
    </fieldset>
    {error && <p className="settings-error" role="alert">{error}</p>}
    {status && <div className="settings-footer">
      <span className="settings-hint" role="status">{status}</span>
    </div>}
  </form>;
}
