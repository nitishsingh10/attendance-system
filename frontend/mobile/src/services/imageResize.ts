import * as ImageManipulator from 'expo-image-manipulator';

const MAX_PHOTO_DIM = 1280;

/**
 * Resizes a captured camera photo so its longest dimension is at most 1280 px
 * before hashing, signing, and uploading (prevents ML service memory spikes).
 */
export async function resizeCapturedPhotoBase64(photo: {
  uri?: string;
  width?: number;
  height?: number;
  base64?: string;
}): Promise<string | null> {
  if (!photo?.uri) {
    return photo?.base64 || null;
  }

  const w = photo.width || 0;
  const h = photo.height || 0;
  const actions: ImageManipulator.Action[] = [];

  if (w > MAX_PHOTO_DIM || h > MAX_PHOTO_DIM || (w === 0 && h === 0)) {
    if (h > w && h > MAX_PHOTO_DIM) {
      actions.push({ resize: { height: MAX_PHOTO_DIM } });
    } else {
      actions.push({ resize: { width: MAX_PHOTO_DIM } });
    }
  }

  const result = await ImageManipulator.manipulateAsync(photo.uri, actions, {
    compress: 0.72,
    format: ImageManipulator.SaveFormat.JPEG,
    base64: true,
  });

  return result.base64 || photo.base64 || null;
}
