// tsc's view of the page's MODULE fork. Metro and Jest resolve `CameraPage.native.bloom` or
// `CameraPage.web.bloom` from `@/components/Camera/CameraPage`: a `.d.ts` is no source file to
// them, where a base `CameraPage.tsx` would win over both (`tsx` comes before `bloom`).
export { CameraPage } from './CameraPage.native.bloom';
