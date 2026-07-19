type EchoWorkerScope = {
	addEventListener(
		type: "message",
		listener: (event: MessageEvent<string>) => void,
	): void;
	postMessage(message: string): void;
};

// App files use DOM types, so the worker global needs a narrow runtime type.
const workerScope = globalThis as unknown as EchoWorkerScope;

workerScope.addEventListener("message", (event) => {
	workerScope.postMessage(`pong:${event.data}`);
});
