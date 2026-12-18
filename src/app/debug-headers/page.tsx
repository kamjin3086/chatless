"use client";

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { debugFetch, extractHeadersFromResponse } from '@/lib/utils/debug-headers';
import { useTranslation } from '@/i18n/useTranslation';

export default function DebugHeadersPage() {
  const t = useTranslation();
  const [url, setUrl] = useState('http://localhost:11434/api/tags');
  const [result, setResult] = useState<string>('');
  const [loading, setLoading] = useState(false);
  // The raw failure detail is kept verbatim; only its label is localized at render time,
  // so switching language after a failure re-labels without touching the raw message.
  const [failure, setFailure] = useState<{ source: 'native' | 'tauri'; detail: string } | null>(null);

  const testConnection = async () => {
    setLoading(true);
    setResult('');
    setFailure(null);
    
    try {
      console.log('🔍 开始测试连接...');
      
      // 使用调试fetch
      const response = await debugFetch(url, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
        }
      });
      
      const headerInfo = extractHeadersFromResponse(response, url, 'GET');
      
      setResult(JSON.stringify({
        status: response.status,
        statusText: response.statusText,
        headers: headerInfo.responseHeaders,
        environment: headerInfo.environment,
        timestamp: headerInfo.timestamp
      }, null, 2));
      
    } catch (error) {
      console.error('❌ 测试失败:', error);
      setFailure({ source: 'native', detail: error instanceof Error ? error.message : String(error) });
    } finally {
      setLoading(false);
    }
  };

  const testTauriFetch = async () => {
    setLoading(true);
    setResult('');
    setFailure(null);
    
    try {
      console.log('🔍 开始测试 Tauri Fetch...');
      
      const { tauriFetch } = await import('@/lib/request');
      const response = await tauriFetch(url, {
        method: 'GET',
        rawResponse: true,
        browserHeaders: true,
        danger: { acceptInvalidCerts: true, acceptInvalidHostnames: true },
        fallbackToBrowserOnError: true,
        verboseDebug: true,
        debugTag: 'ModelList',
      });
      
      const headerInfo = extractHeadersFromResponse(response, url, 'GET');
      
      setResult(JSON.stringify({
        status: response.status,
        statusText: response.statusText,
        headers: headerInfo.responseHeaders,
        environment: headerInfo.environment,
        timestamp: headerInfo.timestamp
      }, null, 2));
      
    } catch (error) {
      console.error('❌ Tauri Fetch 测试失败:', error);
      setFailure({ source: 'tauri', detail: error instanceof Error ? error.message : String(error) });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="container mx-auto p-6 space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>{t('debugHeaders.title')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex gap-2">
            <Input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={t('debugHeaders.urlPlaceholder')}
              className="flex-1"
            />
            <Button onClick={testConnection} disabled={loading}>
              {loading ? t('debugHeaders.testing') : t('debugHeaders.testNativeFetch')}
            </Button>
            <Button onClick={testTauriFetch} disabled={loading} variant="outline">
              {loading ? t('debugHeaders.testing') : t('debugHeaders.testTauriFetch')}
            </Button>
          </div>
          
          {(result || failure) && (
            <div className="mt-4">
              <h3 className="text-lg font-semibold mb-2">{t('debugHeaders.result')}</h3>
              <pre className="bg-slate-100 p-4 rounded-md text-sm overflow-auto max-h-96">
                {failure
                  ? `${t(failure.source === 'native' ? 'debugHeaders.requestError' : 'debugHeaders.tauriFetchError')}: ${failure.detail}`
                  : result}
              </pre>
            </div>
          )}
        </CardContent>
      </Card>
      
      <Card>
        <CardHeader>
          <CardTitle>{t('debugHeaders.instructions')}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-2 text-sm">
            <p>{t('debugHeaders.instruction1')}</p>
            <p>{t('debugHeaders.instruction2')}</p>
            <p>{t('debugHeaders.instruction3')}</p>
            <p>{t('debugHeaders.instruction4')}</p>
            <p>{t('debugHeaders.instruction5')}</p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
} 