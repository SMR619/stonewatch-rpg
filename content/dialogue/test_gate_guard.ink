// Placeholder dialogue for the data checks. Voiced lines carry #line: and #speaker: tags.
// Player choices are not voiced, so they never carry #line: tags.
=== start ===
Halt. The keep is closed after dark. #line:test_guard_001 #speaker:test_guard
* [We bring word from the road.]
    Then speak it quickly. #line:test_guard_002 #speaker:test_guard
    -> END
* [We'll come back at dawn.]
    The wind carries the gate shut behind you. #line:test_narr_001 #speaker:narrator
    -> END
