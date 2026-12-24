import { useState } from 'react';
import { GEMINI_KEY_PATTERN } from '@ingestio/shared';

interface GeminiKeyFieldProps {
  value: string;
  onChange: (value: string) => void;
}

export function isValidGeminiKey(value: string): boolean {
  return GEMINI_KEY_PATTERN.test(value.trim());
}

/**
 * Entry field for the user's own Gemini key. The parent keeps the value in React
 * state only: never write it to storage, a cookie or the URL.
 */
export function GeminiKeyField({ value, onChange }: GeminiKeyFieldProps) {
  // Don't complain while the user is still typing.
  const [hasLeftField, setHasLeftField] = useState(false);
  const isInvalid = hasLeftField && value.trim() !== '' && !isValidGeminiKey(value);

  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-3">
        <label htmlFor="gemini-key" className="text-sm font-medium text-slate-300">
          Gemini API key
        </label>
        {value && (
          <button
            type="button"
            onClick={() => {
              onChange('');
              setHasLeftField(false);
            }}
            className="text-xs text-slate-400 hover:text-red-300 hover:underline"
          >
            Clear key
          </button>
        )}
      </div>
      <input
        id="gemini-key"
        type="password"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onBlur={() => setHasLeftField(true)}
        placeholder="Paste your Gemini API key"
        autoComplete="off"
        spellCheck={false}
        aria-invalid={isInvalid}
        aria-describedby={isInvalid ? 'gemini-key-error gemini-key-help' : 'gemini-key-help'}
        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none aria-invalid:border-red-500"
      />
      {isInvalid && (
        <p id="gemini-key-error" role="alert" className="mt-2 text-sm text-red-300">
          That doesn’t look like a Gemini API key. Check that you copied all of it.
        </p>
      )}
      <div id="gemini-key-help" className="mt-2 grid gap-1 text-xs text-slate-400">
        <p>
          Create one in{' '}
          <a
            href="https://aistudio.google.com/api-keys"
            target="_blank"
            rel="noopener noreferrer"
            className="text-cyan-400 underline"
          >
            Google AI Studio
          </a>
          . Extraction uses your own quota. The key stays in this tab’s memory, is encrypted while
          your job is queued, and is deleted when the job ends.
        </p>
        <p>
          On Gemini’s free tier, Google may use what you upload to improve its products.
        </p>
      </div>
    </div>
  );
}
