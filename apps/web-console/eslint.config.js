import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

/**
 * One rule, and the reason it exists.
 *
 * `lint` in this package was `tsc --noEmit`, which is a type check. A type check cannot see
 * that a hook runs on only some renders, so nothing in the repository could catch the one
 * mistake React punishes hardest: a `use*` call placed below a guard clause. It reads better
 * next to the thing it serves, which is exactly why it keeps happening.
 *
 * It happened twice in one sitting here. The first time React threw "Rendered more hooks than
 * during the previous render" and six unit tests went red, so it was found in seconds. The
 * second time the component was behind a project guard that the unit tests do not render, so
 * the suite stayed green, the types stayed clean, and the page was broken in the browser —
 * found only because the page was opened and looked at.
 *
 * `rules-of-hooks` is the tool written for this. It is an error, not a warning: a warning in a
 * list nobody reads is the same as no rule. The exhaustive-deps rule is deliberately left off
 * for now — this config exists to stop a crash, and turning on a second rule that fires
 * hundreds of times would bury the first.
 */
export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'coverage/**'] },
  {
    // An `eslint-disable` for `exhaustive-deps` exists in the code and that rule is not
    // enabled here, so ESLint calls the directive unused. It is not noise to delete: it
    // records a decision its author made about a dependency array, and it becomes live the
    // day somebody turns the rule on. Reporting it would fail this run for a comment.
    linterOptions: { reportUnusedDisableDirectives: 'off' }
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    // The TypeScript parser, explicitly. Without it every file fails to parse at its first
    // type annotation and the run reports 51 parse errors instead of the one real problem —
    // which is indistinguishable from a rule that found nothing.
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true }, sourceType: 'module' }
    },
    plugins: { 'react-hooks': reactHooks },
    rules: { 'react-hooks/rules-of-hooks': 'error' }
  }
);
