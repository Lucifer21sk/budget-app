
import { getAppConfig, getSession, login, logout, register } from "./api.js";

const loginContainer = document.getElementById("login-container");
const appContainer = document.getElementById("app-container");
const loginForm = document.getElementById("login-form");
const loginError = document.getElementById("login-error");
let onSessionChange = () => {};
let registrationEnabled = false;

export async function initializeAuth(onChange) {
    onSessionChange = onChange;
    try {
        const [session, config] = await Promise.all([getSession(), getAppConfig().catch(() => null)]);
        registrationEnabled = config?.registrationEnabled === true;

        if (session?.user) {
            showApp(session.user);
        } else {
            showLogin();
        }
    } catch (error) {
        showLogin();
    }
}

function showLogin() {
    showLoginForm();
    loginContainer.style.display = "flex";
    appContainer.style.display = "none";
    onSessionChange(false);
}

function showApp(user) {
    loginForm.reset();
    registerForm.reset();
    loginContainer.style.display = "none";
    appContainer.style.display = "flex";

    updateSidebarProfile(user);
    onSessionChange(true);
}

export function initials(name) {
    return String(name ?? "").trim().split(/\s+/u).slice(0, 2)
        .map(part => [...part][0] ?? "").join("").toUpperCase() || "?";
}

export function updateSidebarProfile(user) {
    document.getElementById("user-name").textContent = user.name;
    document.getElementById("user-email").textContent = user.email;
    document.getElementById("sidebar-avatar").textContent = initials(user.name);
}

loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    loginError.textContent = "";

    const email = document.getElementById("login-email").value;
    const password = document.getElementById("login-password").value;

    try {
        const result = await login(email, password);

        if (result?.user) {
            window.location.hash = "dashboard";
            showApp(result.user);
        } else {
            loginError.textContent = "Login failed. Please try again.";
        }
    } catch (error) {
        loginError.textContent = error.message || "Invalid email or password.";
    }
});

document.getElementById("logout-button").addEventListener("click", async () => {
    try {
        await logout();
        showLogin();
    } catch (error) {
        console.error("Logout failed:", error);
    }
});

// Switch between login and registration
const registerForm = document.getElementById("register-form");
const showRegisterButton = document.getElementById("show-register");
const showLoginButton = document.getElementById("show-login");
const backToLogin = document.getElementById("back-to-login");

showRegisterButton.addEventListener("click", () => {
    if (!registrationEnabled) return;
    loginForm.style.display = "none";
    registerForm.style.display = "flex";
    showRegisterButton.parentElement.hidden = true;
    backToLogin.style.display = "block";
    loginError.textContent = "";
});

function showLoginForm() {
    registerForm.style.display = "none";
    loginForm.style.display = "flex";
    showRegisterButton.parentElement.hidden = !registrationEnabled;
    backToLogin.style.display = "none";
    document.getElementById("register-error").textContent = "";
}

showLoginButton.addEventListener("click", showLoginForm);

// Register new account
registerForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    const name = document.getElementById("register-name").value;
    const email = document.getElementById("register-email").value;
    const password = document.getElementById("register-password").value;
    const errorElement = document.getElementById("register-error");

    errorElement.textContent = "";

    try {
        const result = await register(name, email, password);

        if (result?.user) {
            window.location.hash = "dashboard";
            showApp(result.user);
        } else {
            errorElement.textContent = "Registration failed. Please try again.";
        }
    } catch (error) {
        errorElement.textContent = error.message || "Could not create account.";
    }
});
