import jsQR from 'jsqr';
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ImageUp, Keyboard, X } from 'lucide-react';
import { Button, IconButton } from './Button';
import { Input } from './Field';

const NO_CAMERA = '当前浏览器不支持摄像头，请从相册选择二维码图片';

interface QrScannerProps {
  open: boolean;
  onClose: () => void;
  onResult: (text: string) => void;
  title?: string;
  hint?: ReactNode;
  /** 仅由具备现场考勤管理权限的工作人员入口开启。 */
  allowManual?: boolean;
  /** 业务层传入的演示入口，仅用于 Mock 数据。 */
  demo?: ReactNode;
}

/** 识别结果原样交给 onResult，由业务层判断它是什么码。 */
export function QrScanner({ open, ...props }: QrScannerProps) {
  if (!open) return null;
  // 每次打开都重新挂载，状态自然回到初始值。
  return createPortal(<ScannerScreen {...props} />, document.body);
}

function ScannerScreen({
  onClose,
  onResult,
  title = '扫描二维码',
  hint,
  allowManual = false,
  demo,
}: Omit<QrScannerProps, 'open'>) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const doneRef = useRef(false);
  const supported = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
  const [status, setStatus] = useState<'starting' | 'scanning' | 'error'>(supported ? 'starting' : 'error');
  const [error, setError] = useState<string | null>(supported ? null : NO_CAMERA);
  const [manualOpen, setManualOpen] = useState(false);
  const [manual, setManual] = useState('');

  const finish = useCallback(
    (text: string) => {
      if (doneRef.current || !text) return;
      doneRef.current = true;
      onResult(text);
    },
    [onResult],
  );

  useEffect(() => {
    const video = videoRef.current;
    if (!supported || !video) return;

    let stream: MediaStream | null = null;
    let frame = 0;
    let cancelled = false;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });

    const tick = () => {
      if (video.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA && video.videoWidth > 0 && context) {
        const scale = Math.min(1, 720 / video.videoWidth);
        const width = Math.round(video.videoWidth * scale);
        const height = Math.round(video.videoHeight * scale);
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        context.drawImage(video, 0, 0, width, height);
        const image = context.getImageData(0, 0, width, height);
        const code = jsQR(image.data, width, height, { inversionAttempts: 'dontInvert' });
        if (code?.data) {
          finish(code.data);
          return;
        }
      }
      frame = requestAnimationFrame(tick);
    };

    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
      .then((media) => {
        if (cancelled) {
          media.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = media;
        video.srcObject = media;
        return video.play();
      })
      .then(() => {
        if (cancelled) return;
        setStatus('scanning');
        frame = requestAnimationFrame(tick);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setStatus('error');
        const denied = reason instanceof DOMException && reason.name === 'NotAllowedError';
        setError(
          denied ? '摄像头权限被拒绝，请在浏览器设置中允许后重试' : '无法打开摄像头，请从相册选择二维码图片',
        );
      });

    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
      video.srcObject = null;
    };
  }, [supported, finish]);

  const decodeFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('unsupported');
      context.drawImage(bitmap, 0, 0);
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(image.data, canvas.width, canvas.height, { inversionAttempts: 'attemptBoth' });
      if (code?.data) finish(code.data);
      else setError('图片里没有识别到二维码');
    } catch {
      setError('无法读取这张图片');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black text-white">
      <div className="flex items-center gap-2 px-3 pt-[var(--safe-top)]">
        <IconButton label="关闭扫码" tone="inverse" onClick={onClose}>
          <X size={22} />
        </IconButton>
        <h2 className="min-w-0 flex-1 truncate text-md font-semibold">{title}</h2>
      </div>

      <div className="relative min-h-0 flex-1 overflow-hidden">
        <video ref={videoRef} playsInline muted className="absolute inset-0 size-full object-cover" />
        {status !== 'scanning' && <div aria-hidden className="absolute inset-0 bg-black/60" />}

        {status === 'error' ? (
          <div className="absolute inset-0 flex items-center justify-center px-8 text-center">
            <p className="text-sm text-white/80">{error}</p>
          </div>
        ) : (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="relative aspect-square w-[68%] max-w-[268px]">
              <span aria-hidden className="absolute inset-0 rounded-[22px] border border-white/25" />
              <span
                aria-hidden
                className="absolute top-0 left-0 size-8 rounded-tl-[22px] border-t-[3px] border-l-[3px] border-white"
              />
              <span
                aria-hidden
                className="absolute top-0 right-0 size-8 rounded-tr-[22px] border-t-[3px] border-r-[3px] border-white"
              />
              <span
                aria-hidden
                className="absolute bottom-0 left-0 size-8 rounded-bl-[22px] border-b-[3px] border-l-[3px] border-white"
              />
              <span
                aria-hidden
                className="absolute right-0 bottom-0 size-8 rounded-br-[22px] border-r-[3px] border-b-[3px] border-white"
              />
              <span
                aria-hidden
                className="absolute inset-x-4 top-1/2 h-[2px] rounded-full bg-gradient-to-r from-transparent via-brand-bright to-transparent animate-[scan-beam_2.4s_ease-in-out_infinite]"
              />
            </div>
          </div>
        )}
      </div>

      <div className="space-y-3 bg-black px-4 pt-3 pb-[calc(1rem+var(--safe-bottom))]">
        {status === 'scanning' && <p className="text-center text-sm text-white/75">将二维码放入取景框</p>}
        {status === 'starting' && <p className="text-center text-sm text-white/75">正在打开摄像头…</p>}
        {error && status === 'scanning' && <p className="text-center text-sm text-on-ink-danger">{error}</p>}
        {hint && <div className="text-center text-xs text-white/60">{hint}</div>}

        {allowManual && manualOpen ? (
          <div className="flex gap-2">
            <Input
              value={manual}
              onChange={(event) => setManual(event.target.value)}
              placeholder="粘贴二维码内容"
              className="border-white/25 bg-white/10 text-white placeholder:text-white/50 focus:border-white"
              autoFocus
            />
            <Button variant="primary" disabled={!manual.trim()} onClick={() => finish(manual.trim())}>
              确认
            </Button>
          </div>
        ) : (
          <div className="grid auto-cols-fr grid-flow-col gap-2">
            <label className="flex h-11 cursor-pointer items-center justify-center gap-2 rounded-control bg-white/12 text-sm font-medium text-white active:bg-white/20">
              <ImageUp size={17} />
              相册选图
              <input type="file" accept="image/*" className="sr-only" onChange={decodeFile} />
            </label>
            {allowManual && (
              <button
                type="button"
                onClick={() => setManualOpen(true)}
                className="flex h-11 items-center justify-center gap-2 rounded-control bg-white/12 text-sm font-medium text-white active:bg-white/20"
              >
                <Keyboard size={17} />
                手动输入
              </button>
            )}
          </div>
        )}
        {demo && <div className="border-t border-white/15 pt-3">{demo}</div>}
      </div>
    </div>
  );
}
