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
      <div className="mb-1.5 flex min-h-6 items-center justify-between gap-3">
        <label htmlFor="gemini-key" className="text-sm font-semibold">
          Gemini API key
        </label>
        {value && (
          <button
            type="button"
            onClick={() => {
              onChange('');
              setHasLeftField(false);
            }}
            className="text-action"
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
        className="h-10 w-full rounded-sm border border-edge bg-surface px-3 font-mono text-sm placeholder:font-sans placeholder:text-soft hover:border-fg aria-invalid:border-failed"
      />
      {isInvalid && (
        <p id="gemini-key-error" role="alert" className="mt-2 text-sm text-failed">
          That doesn’t look like a Gemini API key. Check that you copied all of it.
        </p>
      )}
      <div id="gemini-key-help" className="mt-2 grid gap-1.5 text-xs leading-relaxed text-soft">
        <p>
          Create one in{' '}
          <a
            href="https://aistudio.google.com/api-keys"
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-fg underline underline-offset-2"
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
