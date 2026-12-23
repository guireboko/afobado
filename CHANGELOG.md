# Changelog

## 0.1.0

First version of afobado.

- `hurry` replays an interaction under several fixed response orders and returns a report.
- `expectSameEnding` does the same and throws the report when an order ends differently.
- `twice` does a step two times in a hurry, and also reports writes that were sent more than once.
- Holds the answers, or the requests themselves when the API is mocked with `page.route`.
- Throws an `AfobadoError` when nothing could be checked, or when two equal replays end differently.
