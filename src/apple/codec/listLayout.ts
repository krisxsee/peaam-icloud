/**
 * Where list lines stand in markdown, shared by the reader and the writer: a line's own column gives its depth against
 * the open list lines above, and a number counts on from the one above at its depth.
 */
export class ListLayout {
  /** The open list lines, shallowest first. */
  private open: { column: number; indent: number }[] = [];
  /** The last number written at each depth. */
  private numbers: (number | undefined)[] = [];

  /** A heading, code or another quote level closes every list. */
  close(): void {
    this.open = [];
    this.numbers = [];
  }

  /** The depth of a list line read at `column`: two to five columns in is one level, whatever the line above. */
  indentAt(column: number): number {
    while (this.open.length && this.open.at(-1)!.column >= column) {
      const last = this.open.pop()!;
      if (last.column === column) return this.place(column, last.indent);
    }
    const base = this.open.at(-1) ?? { column: 0, indent: 0 };
    return this.place(column, base.indent + Math.round((column - base.column) / 4));
  }

  /** The column that reads back as `indent`. */
  columnFor(indent: number): number {
    while (this.open.length && this.open.at(-1)!.indent >= indent) this.open.pop();
    const base = this.open.at(-1) ?? { column: 0, indent: 0 };
    const column = indent === base.indent ? base.column : base.column + 4 * (indent - base.indent) - 2;
    this.place(column, indent);
    return column;
  }

  /** A numbered line at `indent`: it counts on from the one above at its depth, past anything nested between, as Notes shows it; `start` counts only when it `opens` the list. */
  number(indent: number, start: number): { shown: number; opens: boolean } {
    const above = this.numbers[indent];
    const shown = above === undefined ? start : above + 1;
    this.numbers.length = indent;
    this.numbers[indent] = shown;
    return { shown, opens: above === undefined };
  }

  /** A line of another kind at `indent` ends the numbering there and deeper; text outside a list ends all of it. */
  unnumbered(indent = 0): void {
    this.numbers.length = Math.min(this.numbers.length, indent);
  }

  private place(column: number, indent: number): number {
    this.open.push({ column, indent });
    return indent;
  }
}
