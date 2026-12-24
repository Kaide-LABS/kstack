`mizan events-status` prints its report as text, and I want to use it from a script. Please add two options to that command.

`--json`: print the report as one JSON object, and nothing else, on standard output. At the top it has `generated_at`, `db_size_bytes`, `raw_cache_size_bytes`, `staleness_statement` (the same sentences the text report opens with) and `sources`, a list with one object per source in the same order as the text report. Each source has:

- `source_id`, `item_count`, `last_success_at`, `last_success_byte_count`, `trailing_gap_seconds`, `gdelt_interval_warning`
- `late_fetch_count`, `late_item_count`, `excluded_record_count`, `truncated_fetch_count`, `unusable_record_count`
- `gdelt_gaps`: a list of objects with `missing_from`, `missing_to` and `missing_count`
- `recent_failures`: a list of objects with `fetch_id`, `completed_at`, `http_status` and `error_text`
- `window`: `null` when there is nothing to say, otherwise an object with `min_seconds`, `median_seconds`, `max_seconds`, `item_count` and `present_at_first_collection_count`. When I also give `--live-window-threshold`, it has `live_at_or_under_threshold` (how many) and `threshold` as well.

Times are ISO 8601 text, and anything unknown is `null`.

`--source ID`: report only that source. It can be given more than once, and it works for the text report and for the JSON. The order stays the order of the full report, whatever order I give them in, and naming a source twice shows it once. An unknown id is refused the way `events-collect` refuses it.

Without the new options the command must print exactly what it prints today. The other options keep working together with the new ones. When something goes wrong, for example when there is no database yet, the message still goes to standard error, the exit code is the same as now, and standard output stays empty.

Please add tests and mention the options in the documentation.
