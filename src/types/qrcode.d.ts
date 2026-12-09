declare module 'qrcode' {
  type QRCodeOptions = {
    errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H';
    margin?: number;
    width?: number;
  };
  const QRCode: {
    toDataURL(value: string, options?: QRCodeOptions): Promise<string>;
  };
  export default QRCode;
}
