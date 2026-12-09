export default {
  extends: ["@commitlint/config-conventional"],
  // semantic-release ignores a `!` after the type, so a breaking change
  // needs a `BREAKING CHANGE:` footer: a header with `!` doesn't parse.
  parserPreset: {
    parserOpts: { headerPattern: /^(\w*)(?:\((.*)\))?: (.*)$/ },
  },
}
