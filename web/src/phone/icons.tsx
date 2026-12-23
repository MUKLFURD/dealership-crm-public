const PATHS = {
  phone: 'M22 16.9v3a2 2 0 0 1-2.200 2 19.800 19.800 0 0 1-8.600-3.100 19.500 19.500 0 0 1-6-6A19.800 19.800 0 0 1 2.100 4.200 2 2 0 0 1 4.100 2h3a2 2 0 0 1 2 1.700c.1 1 .4 1.900.7 2.800a2 2 0 0 1-.5 2.100L8 9.900a16 16 0 0 0 6 6l1.300-1.300a2 2 0 0 1 2.100-.4c.9.3 1.800.6 2.800.7a2 2 0 0 1 1.800 2z',
  in: 'M16 2v6h6M23 1l-7 7', out: 'M23 7V1h-6M16 8l7-7',
  bell: 'M8.700 3A6 6 0 0 1 18 8c0 2.600.5 4.500 1.200 5.900M17 17H3s3-2 3-9c0-.6.1-1.200.3-1.800M10.300 21a2 2 0 0 0 3.400 0M2 2l20 20',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6',
  smile: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zM8 14s1.500 2 4 2 4-2 4-2M9 9h.01M15 9h.01',
  clip: 'M21.400 11.100l-9.200 9.200a6 6 0 0 1-8.500-8.500l9.200-9.200a4 4 0 0 1 5.700 5.700l-9.200 9.200a2 2 0 0 1-2.800-2.800l8.500-8.500',
  volume: 'M11 5L6 9H2v6h4l5 4zM15.500 8.500a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14', mute: 'M11 5L6 9H2v6h4l5 4zM23 9l-6 6M17 9l6 6',
  dots: 'M12 5h.01M12 12h.01M12 19h.01', keypad: 'M5 5h.01M12 5h.01M19 5h.01M5 12h.01M12 12h.01M19 12h.01M5 19h.01M12 19h.01M19 19h.01', down: 'M5 12h14',
  play: 'M7 4.500v15l12-7.500z', pause: 'M8 5v14M16 5v14',
};
export type IconName = keyof typeof PATHS;
export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={name === 'play' ? 'currentColor' : 'none'} stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: 'none' }}
      strokeWidth={name === 'dots' || name === 'keypad' ? 3 : name === 'pause' ? 4 : 2}>
      {(name === 'in' || name === 'out') && <path d={PATHS.phone} />}<path d={PATHS[name]} />
    </svg>
  );
}
