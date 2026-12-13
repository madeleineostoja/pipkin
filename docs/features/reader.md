# Reader

Reader makes assistant messages easier to read and select in Pi’s terminal UI. It does not change what Pi stores or sends to the model.

Prose is left-aligned and wraps at 90 terminal cells, or sooner on a narrower terminal. Top-level code blocks and tables use the available width. Code keeps Pi’s syntax highlighting and uses a language label instead of visible fences. Tables that Pi renders as a grid keep their column widths and wrapping, but use whitespace between columns and a single rule below the header. Assistant text containing a top-level Mermaid block keeps its native presentation.

In fullscreen mode, Pi’s normal selection and copy actions remove soft wraps and visual padding in supported assistant content. Intentional breaks and rendered code indentation remain. A fully selected hyperlink with a supported destination becomes a Markdown link; a partial label stays plain text. Table selections copy visible text, without the header rule, rather than Markdown or TSV. Pi’s whole-response copy still returns the response Markdown.

Mixed selections that include other surfaces, or selections that cannot be mapped reliably to rendered assistant text, use native copying. In regular mode, the terminal owns selection and copying. User messages, thinking, summaries, tool output and exports are unchanged.
