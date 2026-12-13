export type NumericCameraCapability = {
  kind: 'range';
  min: number;
  max: number;
  step?: number;
  value: number;
};

export type ChoiceCameraCapability = {
  kind: 'choice';
  choices: string[];
  value: string;
};

export type CameraCapability = NumericCameraCapability | ChoiceCameraCapability;

export type CameraDeviceDescriptor = {
  /** Stable adapter-owned id using ASCII letters, digits, period, underscore, or hyphen. */
  id: string;
  adapterId: string;
  label: string;
  model: string;
  connected: boolean;
  transport: 'uvc' | 'hdmi-capture' | 'network' | 'sdk' | 'simulated';
  capabilities: Record<string, CameraCapability>;
};

export type CameraPreviewSession = {
  id: string;
  transport: 'webrtc' | 'mjpeg' | 'hls';
  url: string;
  expiresAt: string;
};

export type CameraAdapter = {
  readonly id: string;
  readonly name: string;
  listDevices(): Promise<CameraDeviceDescriptor[]>;
  setControls?(deviceId: string, controls: Record<string, number | string>): Promise<CameraDeviceDescriptor>;
  startPreview?(deviceId: string, options?: { signal?: AbortSignal }): Promise<CameraPreviewSession>;
  stopPreview?(deviceId: string, sessionId: string): Promise<void>;
};
