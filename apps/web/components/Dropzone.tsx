import { useState } from 'react';
import { FILE_TOO_LARGE_MESSAGE, MAX_UPLOAD_BYTES, MAX_UPLOAD_MB } from '@ingestio/shared';
import { ErrorMessage } from './ErrorMessage';

interface DropzoneProps {
  file: File | null;
  onChange: (file: File | null) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** A quick check for feedback. The upload route checks the size and content itself. */
function getFileError(file: File): string | null {
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (!isPdf) return 'Only PDF files are supported.';
  if (file.size === 0) return 'That file is empty.';
  if (file.size > MAX_UPLOAD_BYTES) return FILE_TOO_LARGE_MESSAGE;
  return null;
}

export function Dropzone({ file, onChange }: DropzoneProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const select = (candidate: File | undefined) => {
    if (!candidate) return;
    const problem = getFileError(candidate);
    setError(problem);
    onChange(problem ? null : candidate);
  };

  return (
    <div className="grid gap-2">
      <div className="flex min-h-6 items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">Document</h2>
        {file && (
          <button type="button" onClick={() => onChange(null)} className="text-action">
            Remove file
          </button>
        )}
      </div>

      {/* The label opens the file picker, and the hidden input takes keyboard focus. */}
      <label
        onDragOver={(event) => {
          event.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setIsDragging(false);
          select(event.dataTransfer.files[0]);
        }}
        className={`relative flex min-h-28 cursor-pointer flex-col justify-end border p-3 pr-10 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus ${
          isDragging
            ? 'border-focus bg-focus/8 text-focus'
            : file
              ? 'border-fg bg-surface text-fg'
              : 'border-edge bg-sunken text-edge hover:border-fg hover:text-fg'
        }`}
      >
        <input
          type="file"
          accept="application/pdf,.pdf"
          aria-label="Upload a PDF"
          className="sr-only"
          onChange={(event) => {
            select(event.target.files?.[0]);
            event.target.value = ''; // so picking the same file again still fires
          }}
        />
        {/* A folded corner, as in the logo. It takes the label's text colour. */}
        <svg
          viewBox="0 0 28 28"
          aria-hidden="true"
          className="absolute -top-px -right-px size-7 overflow-visible fill-surface"
        >
          <path d="M0-1h29v29h-1L0 0Z" />
          <path d="M.5.5v27h27Z" stroke="currentColor" />
        </svg>
        {file ? (
          <>
            <span className="font-mono text-sm font-medium break-all text-fg">{file.name}</span>
            <span className="text-sm text-soft">{formatBytes(file.size)}</span>
          </>
        ) : (
          <>
            <span className="text-sm font-medium text-fg">
              Drag & drop a PDF here, or{' '}
              <span className="underline underline-offset-2">browse</span>
            </span>
            <span className="text-sm text-soft">Up to {MAX_UPLOAD_MB} MB</span>
          </>
        )}
      </label>

      {error && <ErrorMessage>{error}</ErrorMessage>}
    </div>
  );
}
