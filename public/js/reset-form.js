// Password reset form behaviour. Served as a static file (script-src 'self').
// The reset token comes from the form's data-token attribute.
document.getElementById('resetForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  
  const password = document.getElementById('password').value;
  const confirmPassword = document.getElementById('confirmPassword').value;
  const messageDiv = document.getElementById('message');
  const token = document.getElementById('resetForm').dataset.token;
  
  // Clear previous messages
  messageDiv.textContent = '';
  messageDiv.className = 'error';
  
  if (password !== confirmPassword) {
    messageDiv.textContent = 'Le password non corrispondono.';
    return;
  }
  
  if (password.length < 8) {
    messageDiv.textContent = 'La password deve essere almeno di 8 caratteri';
    return;
  }
  
  try {
    const response = await fetch('/api/auth/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ 
        token: token, 
        password: password 
      })
    });
    
    const result = await response.json();
    
    if (response.ok) {
      messageDiv.className = 'success';
      messageDiv.textContent = 'Reset password completato. Ora puoi utilizzare la nuova password.';
      document.getElementById('resetForm').classList.add('hidden');
    } else {
      messageDiv.textContent = result.message || 'Qualcosa è andato storto.';
    }
  } catch (error) {
    messageDiv.textContent = 'Errore di connessione.';
  }
});

// Function to toggle password visibility
function togglePasswordVisibility(fieldId, buttonId) {
  const field = document.getElementById(fieldId);
  const button = document.getElementById(buttonId);
  
  if (field.type === 'password') {
    field.type = 'text';
    button.textContent = 'Nascondi';
  } else {
    field.type = 'password';
    button.textContent = 'Mostra';
  }
}

// Add event listeners for password toggle buttons
document.getElementById('toggle-password').addEventListener('click', function(e) {
  e.preventDefault();
  togglePasswordVisibility('password', 'toggle-password');
});

document.getElementById('toggle-confirmPassword').addEventListener('click', function(e) {
  e.preventDefault();
  togglePasswordVisibility('confirmPassword', 'toggle-confirmPassword');
});