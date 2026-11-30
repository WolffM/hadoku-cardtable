/** One `--host` bridge JVM's line protocol, wherever the JVM runs. */
export interface JvmTransport {
	/** The JVM's host id: what `--host <hostId>` was given. */
	readonly hostId: string;
	/** One protocol line (JSON, no newline) to the JVM's stdin. Lines are delivered in order. */
	send(line: string): void;
	/** Every stdout line, in order. One listener; set before the first line can arrive. */
	onLine(listener: (line: string) => void): void;
	/** The JVM, or the link to it, is gone for good. Fires once. Lines after it are dropped. */
	onExit(listener: (reason: string) => void): void;
	/** End the JVM now. Idempotent. Fires onExit. */
	kill(): void;
	/** Let go without killing (coordinator restart); a later `attach` takes it back. */
	release(): void;
	/**
	 * A launch that does not boot at once (a claw's, which waits for this server's runtime to be packed
	 * and installed there) says here when the boot begins: the JVM's silence is counted from then. Absent,
	 * the boot begins with the launch.
	 */
	onBooting?(listener: () => void): void;
}

export interface JvmLauncher {
	/** Boot a new `--host` JVM. Its first line is `warm` (or it exits). */
	launch(hostId: string, opts: { xmxMb: number }): JvmTransport;
	/** JVMs still running from an earlier coordinator. */
	running(): Promise<string[]>;
	/** Take one back. Lines it printed while nobody was attached are replayed first, in order. */
	attach(hostId: string): JvmTransport;
	/**
	 * Why nothing can be launched here now (a claw whose link is lost), or null. A pool asks before it
	 * stages a launch: staging is sync disk writes, and on the production host's contended disk a relaunch onto a lost
	 * claw held the event loop past every other claw's fencing window.
	 */
	unavailable?(): string | null;
	/**
	 * The launcher settles each JVM's directory itself once it ends (the local one: removed, or kept
	 * as a crash record). Absent, the pool removes it at the JVM's exit (a claw's mirror).
	 */
	readonly settlesRunDirs?: boolean;
}
