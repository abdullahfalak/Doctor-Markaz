"use client";

import { useEffect } from "react";

export type PrivatePreviewState = {
  filename: string;
  mimeType: string;
  objectUrl: string;
};

export function PrivateDocumentPreviewModal({
  preview,
  onClose,
}: {
  preview: PrivatePreviewState | null;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!preview) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [preview, onClose]);

  if (!preview) return null;

  const isPdf = preview.mimeType.toLowerCase().includes("pdf");

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 backdrop-blur-xs p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="private-doc-preview-title"
    >
      <div className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-2xl sm:rounded-3xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200 bg-slate-50">
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-wider text-teal-700">
              Authenticated Private File
            </p>
            <h3
              id="private-doc-preview-title"
              className="text-sm sm:text-base font-bold text-slate-900 truncate"
            >
              {preview.filename}
            </h3>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <a
              href={preview.objectUrl}
              download={preview.filename}
              className="inline-flex items-center justify-center rounded-xl border border-teal-200 bg-white px-3.5 py-2 text-xs font-bold text-[#0F766E] hover:bg-teal-50 transition min-h-[40px]"
            >
              Download
            </a>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close document preview"
              className="inline-flex items-center justify-center rounded-xl bg-slate-200 hover:bg-slate-300 px-3.5 py-2 text-xs font-bold text-slate-800 transition cursor-pointer min-h-[40px]"
            >
              Close
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto bg-slate-100 p-3 sm:p-5 flex items-center justify-center min-h-[320px]">
          {isPdf ? (
            <iframe
              src={preview.objectUrl}
              title={`Preview of ${preview.filename}`}
              className="w-full h-[68vh] rounded-xl border border-slate-300 bg-white"
            />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={preview.objectUrl}
              alt={preview.filename}
              className="max-h-[70vh] max-w-full rounded-xl object-contain shadow-md bg-white"
            />
          )}
        </div>
      </div>
    </div>
  );
}
