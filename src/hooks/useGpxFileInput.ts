import { Capacitor } from '@capacitor/core';
import { FilePicker, type PickedFile } from '@capawesome/capacitor-file-picker';
import { useRef } from 'react';

interface UseGpxFileInputResult {
  inputRef: React.RefObject<HTMLInputElement | null>;
  openFilePicker: (onLoad: (file: File) => void) => void;
  handleFileChange: (
    e: React.ChangeEvent<HTMLInputElement>,
    onLoad: (file: File) => void,
  ) => void;
}

function base64ToFile(base64: string, name: string, mimeType: string): File {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new File([bytes], name, { type: mimeType || 'application/gpx+xml' });
}

function isGpxName(name: string): boolean {
  return name.toLowerCase().endsWith('.gpx');
}

/**
 * The plugin returns empty data when Android refuses to open the file
 * (common for BlueStacks shared folders), so fall back to the WebView's
 * content:// / file:// bridge before giving up.
 */
async function readPickedFile(picked: PickedFile): Promise<File | null> {
  const name = picked.name || 'route.gpx';
  const type = picked.mimeType || 'application/gpx+xml';
  if (picked.data) return base64ToFile(picked.data, name, type);

  const urls = [picked.webPath, picked.path ? Capacitor.convertFileSrc(picked.path) : undefined];
  for (const url of urls) {
    if (!url) continue;
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const blob = await res.blob();
      if (blob.size > 0) return new File([blob], name, { type });
    } catch {
      // try the next source
    }
  }
  return null;
}

/**
 * GPX file picker. On Capacitor Android/iOS uses the native document picker
 * (HTML <input type="file"> is unreliable in WebView / BlueStacks). If the
 * native picker cannot read a file, the next attempt uses the WebView picker.
 */
export function useGpxFileInput(): UseGpxFileInputResult {
  const inputRef = useRef<HTMLInputElement>(null);
  const pendingLoadRef = useRef<((file: File) => void) | null>(null);
  const useWebPickerRef = useRef(false);

  const openFilePicker = (onLoad: (file: File) => void) => {
    pendingLoadRef.current = onLoad;

    if (Capacitor.isNativePlatform() && !useWebPickerRef.current) {
      void (async () => {
        try {
          const result = await FilePicker.pickFiles({
            // GPX MIME types vary on Android — keep filters loose.
            types: [
              'application/gpx+xml',
              'application/octet-stream',
              'text/xml',
              'application/xml',
              '*/*',
            ],
            limit: 1,
            readData: true,
          });
          const picked = result.files[0];
          if (!picked) return;
          if (picked.name && !isGpxName(picked.name)) {
            throw new Error('Please select a .gpx file');
          }
          const file = await readPickedFile(picked);
          if (!file) {
            useWebPickerRef.current = true;
            throw new Error(
              'Android could not open this file.\n\n' +
                'Press "Load GPX File" again to try another file picker. If that also fails, ' +
                'import the file with BlueStacks Media Manager (so it is saved inside BlueStacks) ' +
                'and pick it from Downloads.',
            );
          }
          pendingLoadRef.current?.(file);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (/cancel/i.test(msg)) return;
          console.error(msg);
          window.alert(msg);
        }
      })();
      return;
    }

    useWebPickerRef.current = false;
    inputRef.current?.click();
  };

  const handleFileChange = (
    e: React.ChangeEvent<HTMLInputElement>,
    onLoad: (file: File) => void,
  ) => {
    const file = e.target.files?.[0];
    if (file) {
      onLoad(file);
    }
    e.target.value = '';
  };

  return { inputRef, openFilePicker, handleFileChange };
}
