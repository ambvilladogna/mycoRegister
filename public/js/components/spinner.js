// Full-page busy indicator. Each start() returns its own stop function: the spinner stays
// while anyone is still busy, and calling a stop twice does no harm.
const spinner = {
    init() {
        this.count = 0;
        this.element = document.getElementById('spinner');
        this.element.classList.add('hidden');
    },

    start() {
        this.count++;
        this.element.classList.remove('hidden');
        let stopped = false;
        return () => {
            if (stopped) return;
            stopped = true;
            if (--this.count === 0) this.element.classList.add('hidden');
        };
    }
};

export { spinner };
