// "Mostra / Nascondi" buttons: each .auth-password-toggle acts on the input right before it

function bindPasswordToggles(root) {
    for (const button of root.querySelectorAll('.auth-password-toggle')) {
        const input = button.previousElementSibling;
        button.addEventListener('click', () => {
            const show = input.type === 'password';
            input.type = show ? 'text' : 'password';
            button.textContent = show ? 'Nascondi' : 'Mostra';
        });
    }
}

export { bindPasswordToggles };
