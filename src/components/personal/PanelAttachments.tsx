"use client";

import { useEffect, useRef, useState } from "react";
import { FileText, Paperclip, X } from "lucide-react";
import { createClient } from "@/lib/supabase-browser";
import { ATTACHMENT_ACCEPT, checkAttachment } from "@/lib/attachments";
import { formatBytes } from "@/lib/format";
import { PERSONAL_FILES_BUCKET } from "@/lib/personal";
import type { NoteAttachmentMeta, NoteAttachmentView } from "@/lib/notes";

// Anexos do item pessoal no painel: enviar, abrir e remover. Mesmo bucket
// privado personal-files e mesmas regras de hoje: caminho
// {owner_id}/{creator_id}/{uuid}/{arquivo} (dono, criador e admin alcançam);
// abrir usa URL assinada de 1 hora. Cada mudança grava na hora (onChange).

const SIGNED_TTL = 3600;

function safeStorageName(name: string): string {
  const dot = name.lastIndexOf(".");
  const base =
    (dot > 0 ? name.slice(0, dot) : name)
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-zA-Z0-9._-]+/g, "_")
      .slice(0, 80) || "arquivo";
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, "") : "";
  return ext ? `${base}.${ext}` : base;
}

export default function PanelAttachments({
  metas,
  views,
  canEdit,
  ownerId,
  creatorId,
  onChange,
}: {
  metas: NoteAttachmentMeta[];
  // Anexos já gravados, com URL assinada na carga do detalhe (para abrir).
  views: NoteAttachmentView[];
  canEdit: boolean;
  ownerId: string;
  creatorId: string;
  onChange: (metas: NoteAttachmentMeta[]) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // URLs dos enviados NESTA sessão do painel (ainda sem view assinada do
  // servidor) e os caminhos frescos (remover antes de fechar apaga do Storage).
  const [localUrls, setLocalUrls] = useState<Map<string, string>>(new Map());
  const freshPaths = useRef(new Set<string>());

  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 6000);
    return () => clearTimeout(t);
  }, [error]);

  const urlOf = (path: string): string | null =>
    localUrls.get(path) ?? views.find((v) => v.path === path)?.url ?? null;

  async function upload(file: File) {
    const check = checkAttachment(file);
    if (!check.ok) {
      setError(check.message);
      return;
    }
    setUploading((n) => n + 1);
    try {
      const supabase = createClient();
      const path = `${ownerId}/${creatorId}/${crypto.randomUUID()}/${safeStorageName(file.name)}`;
      const { error: upError } = await supabase.storage
        .from(PERSONAL_FILES_BUCKET)
        .upload(path, file, { contentType: file.type || undefined });
      if (upError) {
        setError(`Falha ao enviar o arquivo: ${upError.message}`);
        return;
      }
      freshPaths.current.add(path);
      const { data } = await supabase.storage
        .from(PERSONAL_FILES_BUCKET)
        .createSignedUrl(path, SIGNED_TTL);
      if (data?.signedUrl) {
        setLocalUrls((m) => new Map(m).set(path, data.signedUrl));
      }
      onChange([
        ...metas,
        { path, name: file.name, size: file.size, mime: file.type || "" },
      ]);
    } finally {
      setUploading((n) => n - 1);
    }
  }

  function remove(path: string) {
    onChange(metas.filter((a) => a.path !== path));
    if (freshPaths.current.has(path)) {
      freshPaths.current.delete(path);
      void createClient().storage.from(PERSONAL_FILES_BUCKET).remove([path]);
    }
  }

  if (metas.length === 0 && !canEdit) return null;

  return (
    <div>
      <p className="mb-1.5 text-xs font-semibold uppercase tracking-[0.12em] text-fg-muted">
        Anexos{" "}
        {metas.length > 0 && (
          <span className="font-normal normal-case tracking-normal text-fg-subtle tabular-nums">
            {metas.length}
          </span>
        )}
      </p>

      {metas.length > 0 && (
        <ul className="mb-1.5 space-y-1">
          {metas.map((a) => {
            const url = urlOf(a.path);
            return (
              <li
                key={a.path}
                className="group/anexo flex items-center gap-2 rounded-lg border border-line bg-surface-2/40 px-2.5 py-1.5 text-sm"
              >
                <FileText size={15} aria-hidden className="shrink-0 text-fg-muted" />
                {url ? (
                  <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={`Abrir ${a.name}`}
                    className="min-w-0 flex-1 truncate text-fg transition hover:text-risd focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd"
                  >
                    {a.name}
                  </a>
                ) : (
                  <span className="min-w-0 flex-1 truncate text-fg">{a.name}</span>
                )}
                <span className="shrink-0 text-xs text-fg-subtle">
                  {formatBytes(a.size)}
                </span>
                {canEdit && (
                  <button
                    type="button"
                    aria-label={`Remover anexo ${a.name}`}
                    title="Remover anexo"
                    onClick={() => remove(a.path)}
                    className="shrink-0 rounded p-0.5 text-fg-subtle opacity-0 transition hover:text-red-500 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 group-hover/anexo:opacity-100"
                  >
                    <X size={14} aria-hidden />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {canEdit && (
        <>
          <button
            type="button"
            disabled={uploading > 0}
            title="Anexar arquivo (documentos, áudio ou .zip/.rar/.7z)"
            aria-label="Anexar arquivo"
            className="flex items-center gap-2 rounded-lg px-1.5 py-1.5 text-sm text-fg-subtle transition hover:text-risd focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-risd disabled:opacity-60"
            onClick={() => fileRef.current?.click()}
          >
            <Paperclip size={15} aria-hidden />
            {uploading > 0 ? "Enviando..." : "Anexar arquivo"}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept={ATTACHMENT_ACCEPT}
            multiple
            className="hidden"
            onChange={(e) => {
              for (const f of Array.from(e.target.files ?? [])) void upload(f);
              e.target.value = "";
            }}
          />
        </>
      )}

      {error && (
        <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}
