import React, { useState } from "react";

const OWN = /^\/api\/uploads\/att_[a-f0-9]+\/[^#]*(?:#w=(\d+)&h=(\d+))?$/i;

/** The words in a picture's place. */
const Note: React.FC<{ alt?: string; children: string }> = ({ alt, children }) => (
  <em className="duet-no-picture">Picture{alt ? ` “${alt}”` : ""} {children}</em>
);

type Props = { src?: string; alt?: string; node?: unknown };

/** A picture in a reply. Only copies Zeus made are loaded; the server gives their size, so nothing moves when one arrives. */
export const Picture: React.FC<Props> = ({ src, alt }) => {
  const [failed, setFailed] = useState(false);
  const own = OWN.exec(src ?? "");
  if (!own) return <Note alt={alt}>not shown: Zeus has no copy of it.</Note>;
  if (failed) return <Note alt={alt}>not shown: it didn't load.</Note>;
  return (
    <img src={src} alt={alt ?? ""} width={own[1]} height={own[2]} loading="lazy" decoding="async" onError={() => setFailed(true)} />
  );
};

/** While a reply is still being written, its pictures have not been copied yet. */
export const ComingPicture: React.FC<Props> = ({ alt }) => <Note alt={alt}>is on its way…</Note>;
