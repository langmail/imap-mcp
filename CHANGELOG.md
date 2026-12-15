## [5.0.2](https://github.com/langmail/imap-mcp/compare/v5.0.1...v5.0.2) (2026-12-15)


### Bug Fixes

* **deps:** bump the npm-minor-and-patch group with 8 updates ([#144](https://github.com/langmail/imap-mcp/issues/144)) ([22b6ca7](https://github.com/langmail/imap-mcp/commit/22b6ca7316b4ed537af85443b414ffe5c27b21c4))

## [5.0.1](https://github.com/langmail/imap-mcp/compare/v5.0.0...v5.0.1) (2026-12-14)


### Bug Fixes

* **send:** keep other deleted messages in Drafts on servers without UIDPLUS ([#143](https://github.com/langmail/imap-mcp/issues/143)) ([cd8c72c](https://github.com/langmail/imap-mcp/commit/cd8c72c848c590de11f55be4999721cf20a838d7)), closes [#142](https://github.com/langmail/imap-mcp/issues/142)

# [5.0.0](https://github.com/langmail/imap-mcp/compare/v4.9.0...v5.0.0) (2026-12-10)


### Bug Fixes

* **config:** encrypt the IMAP connection by default ([#137](https://github.com/langmail/imap-mcp/issues/137)) ([1fe591c](https://github.com/langmail/imap-mcp/commit/1fe591c881f6350a4687ff442dde28bb38e62dae)), closes [#104](https://github.com/langmail/imap-mcp/issues/104)


### BREAKING CHANGES

* **config:** an unset IMAP_USE_SSL no longer means a cleartext
connection. On port 993 imap-mcp now uses TLS, and on any other port it
requires STARTTLS. Set IMAP_USE_SSL=false to connect without encryption
as before.


Claude-Session: https://claude.ai/code/session_01GUiShHHMLZbsvrGQanQSCW

Co-authored-by: Claude <noreply@anthropic.com>

# [4.9.0](https://github.com/langmail/imap-mcp/compare/v4.8.0...v4.9.0) (2026-12-10)


### Bug Fixes

* **preview_email:** route CSS url()s through the image proxy ([#134](https://github.com/langmail/imap-mcp/issues/134)) ([27bcdca](https://github.com/langmail/imap-mcp/commit/27bcdcae8ffc30f7fca533813c83d5353d27504e))


### Features

* **drafts:** list a blobId for each file a draft carries ([#133](https://github.com/langmail/imap-mcp/issues/133)) ([9a00b93](https://github.com/langmail/imap-mcp/commit/9a00b93628bf89c5a0ccdffff5b820759e72dbf9)), closes [#128](https://github.com/langmail/imap-mcp/issues/128)

# [4.8.0](https://github.com/langmail/imap-mcp/compare/v4.7.0...v4.8.0) (2026-12-09)


### Features

* **preview_email:** show an email rendered inline in the conversation ([#130](https://github.com/langmail/imap-mcp/issues/130)) ([647b1ca](https://github.com/langmail/imap-mcp/commit/647b1ca759d590eb9acc0bd09cb47a1d718f7ee7)), closes [#51](https://github.com/langmail/imap-mcp/issues/51)

# [4.7.0](https://github.com/langmail/imap-mcp/compare/v4.6.0...v4.7.0) (2026-12-09)


### Features

* save attachments and messages to disk and attach files from disk ([#127](https://github.com/langmail/imap-mcp/issues/127)) ([cf0c6ae](https://github.com/langmail/imap-mcp/commit/cf0c6ae6d1ef8f1a1829490775520eeb8d5d45c0)), closes [#48](https://github.com/langmail/imap-mcp/issues/48)

# [4.6.0](https://github.com/langmail/imap-mcp/compare/v4.5.0...v4.6.0) (2026-12-09)


### Bug Fixes

* **imap:** open a fresh connection after the shared one sat idle ([#125](https://github.com/langmail/imap-mcp/issues/125)) ([7daecd9](https://github.com/langmail/imap-mcp/commit/7daecd95fd952276ae56bc46a4d952d69381a2a3)), closes [#95](https://github.com/langmail/imap-mcp/issues/95)


### Features

* **update_draft:** edit a staged draft in place ([#122](https://github.com/langmail/imap-mcp/issues/122)) ([5a510ea](https://github.com/langmail/imap-mcp/commit/5a510ea8eef66ea16a355fa3d2e0e9372028180d)), closes [#59](https://github.com/langmail/imap-mcp/issues/59)

# [4.5.0](https://github.com/langmail/imap-mcp/compare/v4.4.0...v4.5.0) (2026-12-08)


### Features

* **delete_draft:** delete a staged draft for good ([#119](https://github.com/langmail/imap-mcp/issues/119)) ([ec3ca56](https://github.com/langmail/imap-mcp/commit/ec3ca56f4c1988c0d640218f495b9fa8f60cc3b7)), closes [#58](https://github.com/langmail/imap-mcp/issues/58)

# [4.4.0](https://github.com/langmail/imap-mcp/compare/v4.3.0...v4.4.0) (2026-12-08)


### Features

* **send_draft:** send a draft the user wrote in their mail app ([#117](https://github.com/langmail/imap-mcp/issues/117)) ([8fabc1d](https://github.com/langmail/imap-mcp/commit/8fabc1d7cda5f6fe4d9466db17b077a26c71b3cf))

# [4.3.0](https://github.com/langmail/imap-mcp/compare/v4.2.0...v4.3.0) (2026-12-08)


### Features

* **tools:** reply to and forward mail in one call ([#118](https://github.com/langmail/imap-mcp/issues/118)) ([fafc276](https://github.com/langmail/imap-mcp/commit/fafc276da8fbc5af2ebde9d794588ccd74e9fdad)), closes [#62](https://github.com/langmail/imap-mcp/issues/62)

# [4.2.0](https://github.com/langmail/imap-mcp/compare/v4.1.0...v4.2.0) (2026-12-08)


### Features

* **send_draft:** send a staged draft over SMTP ([#113](https://github.com/langmail/imap-mcp/issues/113)) ([42eaa7c](https://github.com/langmail/imap-mcp/commit/42eaa7c7a63a88fea3c9597065683aeb4cfac931)), closes [#61](https://github.com/langmail/imap-mcp/issues/61)

# [4.1.0](https://github.com/langmail/imap-mcp/compare/v4.0.0...v4.1.0) (2026-12-08)


### Bug Fixes

* keep compiled tests out of the published package ([#112](https://github.com/langmail/imap-mcp/issues/112)) ([75a333c](https://github.com/langmail/imap-mcp/commit/75a333c9d0caf13baf9b9c8f2c5bc173034d8f94)), closes [#99](https://github.com/langmail/imap-mcp/issues/99)


### Features

* **drafts:** list and read staged drafts with list_drafts and get_draft ([#111](https://github.com/langmail/imap-mcp/issues/111)) ([a033a36](https://github.com/langmail/imap-mcp/commit/a033a365a2a970e44e38eb2c060dcfec3d444df1)), closes [#57](https://github.com/langmail/imap-mcp/issues/57)

# [4.0.0](https://github.com/langmail/imap-mcp/compare/v3.0.0...v4.0.0) (2026-12-07)


### Features

* **create_draft:** stage replies, forwards, Cc, Bcc, HTML and attachments ([#101](https://github.com/langmail/imap-mcp/issues/101)) ([7772c1c](https://github.com/langmail/imap-mcp/commit/7772c1cd4af6f526f7e9d7396916cf23a7340dd4)), closes [#46](https://github.com/langmail/imap-mcp/issues/46) [#46](https://github.com/langmail/imap-mcp/issues/46)


### BREAKING CHANGES

* **create_draft:** create_draft's `to` is now a list of addresses and `body`
is now `text`. Configs and prompts that pass a single `to` string or
`body` must switch to `to: ["…"]` and `text`. Refusals are now tool errors
instead of thrown errors.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01GUiShHgnVEy2SEGEWVdDHT

* fix(create_draft): quote and forward HTML-only mail, keep inline images

An HTML-only original now gets its text from langmail for the quote and
the forward's text part, forwarded inline images keep their cid: links,
an html-only forward note reaches the text part, and a follow-up to the
account's own message goes to whom it was sent.

# [3.0.0](https://github.com/langmail/imap-mcp/compare/v2.2.0...v3.0.0) (2026-12-07)


### Features

* require a Node that offers post-quantum key exchange ([#105](https://github.com/langmail/imap-mcp/issues/105)) ([5e83371](https://github.com/langmail/imap-mcp/commit/5e8337159b139199854ba4b5c709eecad0553f3c)), closes [#103](https://github.com/langmail/imap-mcp/issues/103)


### BREAKING CHANGES

* imap-mcp now requires Node ^22.20.0 || >=24.5.0; Node 20,
22.0 to 22.19 and 24.0 to 24.4 are no longer supported.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01GUiShHjLYBVFYab1vkXwBa

# [2.2.0](https://github.com/langmail/imap-mcp/compare/v2.1.0...v2.2.0) (2026-12-07)


### Features

* speak MCP 2026-07-28 by moving to the TypeScript SDK v2 ([#100](https://github.com/langmail/imap-mcp/issues/100)) ([2db20c5](https://github.com/langmail/imap-mcp/commit/2db20c5fd20c80edac00199ca3fee3b3d8247860)), closes [#98](https://github.com/langmail/imap-mcp/issues/98)

# [2.1.0](https://github.com/langmail/imap-mcp/compare/v2.0.2...v2.1.0) (2026-12-07)


### Features

* **create_draft:** return a draftId that stays with the draft ([#96](https://github.com/langmail/imap-mcp/issues/96)) ([9943b31](https://github.com/langmail/imap-mcp/commit/9943b3127efee0b56d3589742d61bd147b422de1)), closes [#56](https://github.com/langmail/imap-mcp/issues/56)

## [2.0.2](https://github.com/langmail/imap-mcp/compare/v2.0.1...v2.0.2) (2026-12-04)


### Bug Fixes

* lead the one-liner with "IMAP MCP server" and point homepage at Langmail ([#88](https://github.com/langmail/imap-mcp/issues/88)) ([524b3e8](https://github.com/langmail/imap-mcp/commit/524b3e840f43b37c7258337dcd802cb31f0f911c)), closes [#81](https://github.com/langmail/imap-mcp/issues/81)

## [2.0.1](https://github.com/langmail/imap-mcp/compare/v2.0.0...v2.0.1) (2026-12-04)


### Bug Fixes

* list imap-mcp with keywords, a title, a website and the access level ([#89](https://github.com/langmail/imap-mcp/issues/89)) ([5f6754c](https://github.com/langmail/imap-mcp/commit/5f6754c8afc5264a6cb1e382ace33f51a88f123e)), closes [#83](https://github.com/langmail/imap-mcp/issues/83)
* name the missing IMAP settings when a tool is called unconfigured ([#91](https://github.com/langmail/imap-mcp/issues/91)) ([aab0bd2](https://github.com/langmail/imap-mcp/commit/aab0bd2a6e3107324b4225144775941b42dc0a8f)), closes [#84](https://github.com/langmail/imap-mcp/issues/84)
* point unsubscribe_from_list at archive_emails and move_emails ([#90](https://github.com/langmail/imap-mcp/issues/90)) ([0b85a83](https://github.com/langmail/imap-mcp/commit/0b85a830e7b9e01b7ae82e22b807ec38aa3139d3)), closes [#75](https://github.com/langmail/imap-mcp/issues/75)

# [2.0.0](https://github.com/langmail/imap-mcp/compare/v1.5.0...v2.0.0) (2026-12-04)


### Features

* verify the IMAP server certificate, with IMAP_TLS_REJECT_UNAUTHORIZED to opt out ([#78](https://github.com/langmail/imap-mcp/issues/78)) ([f3493fd](https://github.com/langmail/imap-mcp/commit/f3493fddfa3dc834bae5f7bb1872bbb3c02e58f1))


### BREAKING CHANGES

* the IMAP server certificate is now verified by default.
Set IMAP_TLS_REJECT_UNAUTHORIZED=false to connect to a server with a
self-signed or otherwise untrusted certificate.


Claude-Session: https://claude.ai/code/session_01GUiShFb9MxfnfQL6KkFJ6B

Co-authored-by: Claude <noreply@anthropic.com>

# [1.5.0](https://github.com/langmail/imap-mcp/compare/v1.4.0...v1.5.0) (2026-12-04)


### Features

* archive, move, trash and mark mail with four new tools ([#73](https://github.com/langmail/imap-mcp/issues/73)) ([5655580](https://github.com/langmail/imap-mcp/commit/5655580852d337be3ec61378f61780b4185ad1d8)), closes [#45](https://github.com/langmail/imap-mcp/issues/45)

# [1.4.0](https://github.com/langmail/imap-mcp/compare/v1.3.0...v1.4.0) (2026-12-04)


### Bug Fixes

* start the server when launched through npx or a bin link ([#74](https://github.com/langmail/imap-mcp/issues/74)) ([4753e84](https://github.com/langmail/imap-mcp/commit/4753e843c60910f8d7b1dcd592fcc3e6bf48da88)), closes [#70](https://github.com/langmail/imap-mcp/issues/70)


### Features

* unsubscribe from a mailing list with unsubscribe_from_list ([#76](https://github.com/langmail/imap-mcp/issues/76)) ([3858688](https://github.com/langmail/imap-mcp/commit/3858688123583dadf878c830731b4a6afb813144)), closes [#50](https://github.com/langmail/imap-mcp/issues/50)

# [1.3.0](https://github.com/langmail/imap-mcp/compare/v1.2.0...v1.3.0) (2026-12-03)


### Features

* read a whole conversation with get_thread ([#68](https://github.com/langmail/imap-mcp/issues/68)) ([e60d006](https://github.com/langmail/imap-mcp/commit/e60d0069692a82c75f0e7dc3d5d784d042e7110b)), closes [#55](https://github.com/langmail/imap-mcp/issues/55)

# [1.2.0](https://github.com/langmail/imap-mcp/compare/v1.1.0...v1.2.0) (2026-12-03)


### Features

* search and read mail in any IMAP folder with search_emails and get_email ([#66](https://github.com/langmail/imap-mcp/issues/66)) ([8b5c985](https://github.com/langmail/imap-mcp/commit/8b5c98544cdfe46d3185ee395190268d93ff861a)), closes [#54](https://github.com/langmail/imap-mcp/issues/54)

# [1.1.0](https://github.com/langmail/imap-mcp/compare/v1.0.1...v1.1.0) (2026-12-03)


### Features

* **access:** let users limit the agent with access levels ([#63](https://github.com/langmail/imap-mcp/issues/63)) ([9f9929f](https://github.com/langmail/imap-mcp/commit/9f9929f27c8e9af4f8c6e5cc95fa112426d31836)), closes [#60](https://github.com/langmail/imap-mcp/issues/60)

## [1.0.1](https://github.com/langmail/imap-mcp/compare/v1.0.0...v1.0.1) (2026-12-02)


### Bug Fixes

* **license:** offer imap-mcp under MIT OR Apache-2.0 ([#52](https://github.com/langmail/imap-mcp/issues/52)) ([0e294fd](https://github.com/langmail/imap-mcp/commit/0e294fd6ae336abafa69c7f79a65ef59ebf4578d)), closes [#37](https://github.com/langmail/imap-mcp/issues/37)

# [1.0.0](https://github.com/langmail/imap-mcp/compare/v0.1.3...v1.0.0) (2026-12-01)


### Features

* rename the create-draft tool to create_draft ([#33](https://github.com/langmail/imap-mcp/issues/33)) ([2a11ee4](https://github.com/langmail/imap-mcp/commit/2a11ee48fb632dcd53562d9aad11c68876bc569a)), closes [#32](https://github.com/langmail/imap-mcp/issues/32) [#32](https://github.com/langmail/imap-mcp/issues/32)


### BREAKING CHANGES

* the tool create-draft is renamed to create_draft.
Configs and prompts that name create-draft must use create_draft.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01GUiShHa5g7XczPVrEksuP4

* docs: name create_draft in the README header

The header that came in from main still named the old create-draft.

## [0.1.3](https://github.com/langmail/imap-mcp/compare/v0.1.2...v0.1.3) (2026-12-01)


### Bug Fixes

* **deps:** bump the npm-minor-and-patch group across 1 directory with 12 updates ([#19](https://github.com/langmail/imap-mcp/issues/19)) ([152d40c](https://github.com/langmail/imap-mcp/commit/152d40cd62b9190dc56a089fe05ce127545ac5bf))

## [0.1.2](https://github.com/langmail/imap-mcp/compare/v0.1.1...v0.1.2) (2026-11-26)


### Bug Fixes

* **create-draft:** save to the folder the server marks as Drafts ([#14](https://github.com/langmail/imap-mcp/issues/14)) ([02e3030](https://github.com/langmail/imap-mcp/commit/02e30302e7d569792a64aa184f06346ec9813b27)), closes [#3](https://github.com/langmail/imap-mcp/issues/3)

## [0.1.1](https://github.com/langmail/imap-mcp/compare/v0.1.0...v0.1.1) (2026-11-19)


### Bug Fixes

* publish from langmail/imap-mcp and list in the MCP Registry ([#4](https://github.com/langmail/imap-mcp/issues/4)) ([bb4e327](https://github.com/langmail/imap-mcp/commit/bb4e3270f0027b2fd08787bde6bc334839b1b1db))

# 1.0.0 (2025-06-25)


### Bug Fixes

* module imports ([b7c42c1](https://github.com/langmail/imap-mcp/commit/b7c42c15fdcdf7f487752f6b243ecc1f033f53a1))


### Features

* implement create-draft ([af78b49](https://github.com/langmail/imap-mcp/commit/af78b49c5ccf19457bd2beae368d06d993782491))
* implement create-draft ([a66dba8](https://github.com/langmail/imap-mcp/commit/a66dba8428752b17aafc753046736dc2f1d72edd))
