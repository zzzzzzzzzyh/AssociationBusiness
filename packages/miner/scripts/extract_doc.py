"""Extract local documents; stdout is a single UTF-8 JSON object."""
import json
import pathlib
import sys


def main():
    path = pathlib.Path(sys.argv[1])
    if path.suffix.lower() == '.pdf':
        import fitz
        with fitz.open(path) as document:
            title = document.metadata.get('title') or path.stem
            text = '\n'.join(page.get_text() for page in document)
    elif path.suffix.lower() == '.docx':
        from docx import Document
        document = Document(path)
        title = document.core_properties.title or path.stem
        # iter_inner_content retains paragraph/table order.
        from docx.table import Table
        text = '\n'.join('\n'.join('\t'.join(cell.text for cell in row.cells) for row in item.rows)
                         if isinstance(item, Table) else item.text
                         for item in document.iter_inner_content())
    else:
        raise ValueError('Only .pdf and .docx are supported')
    print(json.dumps({'title': title, 'text': text}, ensure_ascii=False))


if __name__ == '__main__':
    try:
        main()
    except ImportError as error:
        print(f'{error}. Install dependencies: python -m pip install PyMuPDF python-docx', file=sys.stderr)
        sys.exit(1)
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
