/**
 * A filter chip's words (`.filter-chip`, in `ActiveFilters` and `TagPicker`), in an
 * element of their own so that they, and not the ×, are what yields to a narrow row. As
 * a bare text node beside the icon the words were an anonymous flex item, which can
 * neither shrink below its text nor take an ellipsis, so a long value (a URL, a
 * merchant's full name) ran past the chip's edge and took the × with it. The `title` is
 * for the ellipsis, the one place `title` stays (see AGENTS.md, Tooltips).
 */
export function ChipLabel({ text }: { text: string }) {
  return (
    <span className="filter-chip-label" title={text}>
      {text}
    </span>
  );
}
