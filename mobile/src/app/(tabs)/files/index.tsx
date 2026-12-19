// Files-OWNED — Files tab: "This PC" without a path, a folder with ?path=… (folders push this same route).
// Mock mode only (screenshots): ?upload=demo shows the design's upload capsule ("Uploading 3 photos · 62%").
import { useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { isMockMode } from '@/core/api';
import { FilesScreen, showDemoUpload } from '@/features/files';

export default function FilesRoute() {
  const { path, upload } = useLocalSearchParams<{ path?: string; upload?: string }>();
  useEffect(() => {
    if (upload === 'demo' && isMockMode()) showDemoUpload();
  }, [upload]);
  return <FilesScreen path={path} />;
}
