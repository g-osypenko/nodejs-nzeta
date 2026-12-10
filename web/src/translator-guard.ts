/**
 * Keeps the site alive under a browser page translator (Chrome / Edge / Yandex "Translate this
 * page"). The translator swaps React's text nodes for its own <font> wrappers; when React later
 * removes or inserts next to a node the translator moved, the DOM throws
 * "removeChild / insertBefore: the node is not a child of this node" and the whole page falls into
 * the error screen. A long-standing React issue (facebook/react#11538) with no fix in React itself.
 *
 * Here the two DOM calls tolerate a moved node instead of throwing:
 * - removeChild of a node that is no longer here removes it from where it is now (or does nothing
 *   if the translator already took it out);
 * - insertBefore next to a moved reference inserts next to it where it is now, or at the end.
 * A translated text may still lag behind a change until the page is translated again; the page
 * no longer crashes. The site's own languages (web/src/i18n.tsx) remain the real answer.
 */
export function guardAgainstPageTranslators(): void {
  if (typeof Node !== 'function') return;
  const proto = Node.prototype;
  const removeChild = proto.removeChild;
  const insertBefore = proto.insertBefore;

  proto.removeChild = function guardedRemoveChild<T extends Node>(this: Node, child: T): T {
    if (child.parentNode === this) return removeChild.call(this, child) as T;
    if (child.parentNode !== null) removeChild.call(child.parentNode, child);
    return child;
  };

  proto.insertBefore = function guardedInsertBefore<T extends Node>(
    this: Node,
    node: T,
    ref: Node | null,
  ): T {
    if (ref === null || ref.parentNode === this) return insertBefore.call(this, node, ref) as T;
    if (ref.parentNode !== null) return insertBefore.call(ref.parentNode, node, ref) as T;
    return insertBefore.call(this, node, null) as T;
  };
}
