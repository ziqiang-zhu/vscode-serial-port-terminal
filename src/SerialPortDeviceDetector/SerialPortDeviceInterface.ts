export type SerialPortDeviceStatus = 'connected' | 'disconnected' | 'connecting';

export interface SerialPortDeviceInterface {
  readonly path: string;
  readonly vendorId: string;
  readonly productId: string;
  readonly manufacturer: string;
  readonly manufacturerName: string | undefined;
  readonly serialNumber: string;
  readonly locationId: string;
  readonly sessionTarget: string | undefined;
  readonly identity: string;
  readonly status: SerialPortDeviceStatus;
  setStatus(status: SerialPortDeviceStatus): void;
}
