// Parts of the browser app that do not exist inside the editor (sign-out, QR sharing, the laptop camera relay).
// The office shell does not render them when it is hosted; this keeps their code out of the bundle.
export const AdminLink = () => null;
export const ShareOffice = () => null;
export const CameraRelay = () => null;
