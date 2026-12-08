import type { ReactElement } from 'react';
import icon from './assets/nzeta-icon.svg';
import type { GuideBlock as Block } from './guides';

/** One block of a guide: a paragraph, a sub-heading, numbered steps, a warning or a video. */
export function GuideBlock({ block, soon }: { block: Block; soon: string }): ReactElement {
  if (block.kind === 'text') return <p>{block.text}</p>;
  if (block.kind === 'heading') return <h2>{block.text}</h2>;
  if (block.kind === 'warning') return <p className="warning">{block.text}</p>;
  if (block.kind === 'steps') {
    return (
      <ol className="guide-steps">
        {block.items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ol>
    );
  }
  if (block.src === null) {
    return (
      <figure className="guide-video placeholder">
        <img src={icon} alt="" className="zeta-breath" width="96" height="96" />
        <figcaption className="muted">{soon}</figcaption>
      </figure>
    );
  }
  const isFile = block.src.startsWith('/');
  return (
    <figure className="guide-video">
      {isFile ? (
        <video src={block.src} controls playsInline preload="metadata" />
      ) : (
        <iframe
          src={block.src}
          title={block.caption ?? 'video'}
          allow="fullscreen; picture-in-picture"
          loading="lazy"
        />
      )}
      {block.caption && <figcaption className="muted">{block.caption}</figcaption>}
    </figure>
  );
}
