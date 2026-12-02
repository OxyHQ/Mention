// Native bundles have no async chunks, so a lazy boundary would only add a
// fallback frame: native imports the tag field directly, as before
// LazyTagField.web.tsx.
export { commitTag, TagField } from '@oxy.so/bloom/tag-field';
