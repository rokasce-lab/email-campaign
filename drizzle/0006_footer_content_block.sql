-- footerSnippet: the old default `{{{ snippet "footer-retina-badges_newbb" }}}`
-- was a guess; production uses the content block below. Only a stored value
-- equal to the old default moves, so an admin's own footer is left alone. A
-- fresh install has no row yet and gets the new default from the seed.
UPDATE `settings`
SET `value` = '"{{content_blocks.${V-footer-billings-note-v2_LOC}}}"',
	`version_no` = `version_no` + 1,
	`updated_at` = unixepoch()
WHERE `key` = 'footerSnippet'
	AND `value` = '"{{{ snippet \"footer-retina-badges_newbb\" }}}"';
