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
    <div className="grid gap-3">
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
        className={`relative flex cursor-pointer flex-col items-center gap-3 rounded-2xl border-2 border-dashed p-6 text-center transition-colors has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-cyan-400 sm:p-10 ${
          isDragging
            ? 'border-cyan-400 bg-cyan-500/10'
            : 'border-slate-700 bg-slate-900/60 hover:border-slate-500'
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
        <span
          aria-hidden="true"
          className="flex h-12 w-12 items-center justify-center rounded-xl bg-slate-800 text-2xl"
        >
          📄
        </span>
        {file ? (
          <span className="max-w-full">
            <span className="block font-medium break-all text-slate-100">{file.name}</span>
            <span className="block text-sm text-slate-400">{formatBytes(file.size)}</span>
          </span>
        ) : (
          <span>
            <span className="block font-medium text-slate-200">
              Drag & drop a PDF here, or <span className="text-cyan-400">browse</span>
            </span>
            <span className="block text-sm text-slate-400">Up to {MAX_UPLOAD_MB} MB</span>
          </span>
        )}
      </label>

      {file && (
        <button
          type="button"
          onClick={() => onChange(null)}
          className="justify-self-center text-xs text-slate-400 hover:text-red-300 hover:underline"
        >
          Remove file
        </button>
      )}
      {error && <ErrorMessage>{error}</ErrorMessage>}
    </div>
  );
}
